"""Sends feed changes to other phones' Live Activities through APNs, after the commit that made them.

Nothing is queued per change: a token whose ``sent_revision`` isn't its feed's revision is owed the feed as it is now. So
a replayed tap sends nothing, a crash loses nothing, quick changes merge, and a late retry can't bring back an ended feed.
A claim holds a token for ``LEASE``, so two replicas never send for one activity at once and its pushes stay in order.
Only that claim can settle it: a worker that stalls past its lease finds the token claimed again and changes nothing.

A token goes only to its owner while they are still in the space and the phone's care token still matches it, checked
in the claim itself, so a person removed from the family, or a phone that moved to another baby, never gets another.
"""

import asyncio
import base64
import json
import logging
import re
from datetime import timedelta
from typing import NamedTuple
from uuid import UUID, uuid4

import httpx
import jwt
from sqlalchemy import delete, func, or_, select, update

from app.domains.baby import security
from app.domains.baby.lifecycle import now
from app.domains.baby.live_activities import OWED, push_payload, tokens_available
from app.domains.baby.models import BabyRecord, BabySpaceMember
from app.domains.baby.push_worker import BabyPushWorker, retry_after_seconds
from app.domains.baby.share_models import BabyCareCredential, BabyLiveActivityToken

logger = logging.getLogger("hafa.baby.live_activity")
HOSTS = {"production": "https://api.push.apple.com", "sandbox": "https://api.sandbox.push.apple.com"}
PROVIDER_TOKEN_AGE = timedelta(minutes=50)  # APNs refuses one over an hour old, or renewed within 20 minutes.
REQUEST_SECONDS = 10
LEASE = timedelta(seconds=30)  # Longer than a request can take.
SPACING = timedelta(seconds=1)  # An aps timestamp is whole seconds, so each of one activity's is later than the last.
EXPIRATION = timedelta(minutes=15)  # A phone offline longer gets the feed from its own sync.
# Tries at one revision: 10s doubling to 5 minutes, about 15 minutes in all, as long as APNs would keep an update. A
# final ``end`` is retried for as long as its token lasts, since nothing else takes the card down.
MAX_ATTEMPTS = 8
FIRST_BACKOFF_SECONDS = 5
MAX_BACKOFF_SECONDS = 300
CLAIM_SIZE = 50
WATCH_SECONDS, IDLE_SECONDS = 60, 3600  # With cards out there (another replica may take the change), and with none.
GONE_REASONS = {"BadDeviceToken", "DeviceTokenNotForTopic", "ExpiredToken", "Unregistered"}


class Push(NamedTuple):
    id: UUID
    token: str
    environment: str
    revision: int
    attempts: int
    payload: dict
    final: bool
    lease: UUID


def backoff_seconds(attempts, wait=None):
    return min(max(FIRST_BACKOFF_SECONDS * 2 ** attempts, wait or 0), MAX_BACKOFF_SECONDS)


class ApnsSender:
    def __init__(self, transport=None):
        # The transport itself, not an httpx client: a client logs each URL, and Sentry records it, and APNs puts the
        # device token in the URL.
        self.owned = transport is None
        self.transport = transport or httpx.AsyncHTTPTransport(http2=True)
        self.signed, self.signed_at = None, None

    async def aclose(self):
        await self.transport.aclose()
        if self.owned:  # Ready for the next start.
            self.transport = httpx.AsyncHTTPTransport(http2=True)

    def provider_token(self):
        moment = now()
        if self.signed is None or moment - self.signed_at >= PROVIDER_TOKEN_AGE:
            settings = security.get_settings()
            missing = [name for name in ("apns_key_id", "apns_team_id", "apns_topic")
                       if not str(getattr(settings, name, "") or "").strip()]
            if missing:
                raise ValueError("APNs settings missing: " + ", ".join(missing))
            key = settings.apns_private_key.get_secret_value().strip()
            if "BEGIN" not in key:
                key = base64.b64decode(key).decode()
            self.signed = jwt.encode({"iss": settings.apns_team_id.strip(), "iat": int(moment.timestamp())},
                                     key.replace("\\n", "\n"), algorithm="ES256", headers={"kid": settings.apns_key_id.strip()})
            self.signed_at = moment
        return self.signed

    async def send(self, push):
        """("sent" | "gone" | "retry" | "refused", a reason safe to log, seconds APNs asked to wait)."""
        request = httpx.Request(
            "POST", f"{HOSTS[push.environment]}/3/device/{push.token}", content=json.dumps(push.payload),
            headers={
                "authorization": f"bearer {self.provider_token()}", "apns-push-type": "liveactivity",
                "content-type": "application/json",
                "apns-topic": security.get_settings().apns_topic.strip(), "apns-priority": "10",
                "apns-expiration": str(int((now() + EXPIRATION).timestamp())),
            },
            extensions={"timeout": dict.fromkeys(("connect", "read", "write", "pool"), REQUEST_SECONDS)},
        )
        try:
            async with asyncio.timeout(REQUEST_SECONDS):
                response = await self.transport.handle_async_request(request)
                try:
                    body = await response.aread()
                finally:
                    await response.aclose()
        except (TimeoutError, httpx.HTTPError) as error:
            return "retry", type(error).__name__, None
        if response.status_code == 200:
            return "sent", "", None
        try:
            reason = str(json.loads(body)["reason"])
        except (KeyError, TypeError, ValueError):
            reason = ""
        reason = reason if re.fullmatch(r"[A-Za-z]{1,60}", reason) else f"http_{response.status_code}"
        if response.status_code == 410 or reason in GONE_REASONS:
            return "gone", reason, None
        if response.status_code in {403, 429} or response.status_code >= 500:  # 403 is our key, not this phone's token.
            return "retry", reason, retry_after_seconds(response)
        return "refused", reason, None


class LiveActivityWorker(BabyPushWorker):
    """The reminder worker's commit listeners and loop, with its own work."""

    def __init__(self, *args, transport=None, **kwargs):
        super().__init__(*args, **kwargs)
        self.apns = ApnsSender(transport)

    def note_changes(self, session, context):
        """A feed changed, or a phone registered a card that is behind it. Not the sender's own writes to its tokens."""
        try:
            if session.info.pop(OWED, False) or any(isinstance(row, BabyRecord) and row.kind == "feeding"
                                                    for row in (*session.new, *session.dirty, *session.deleted)):
                session.info[self] = (set(), set())
        except Exception as error:
            logger.warning("Live Activity wake lost: %s", type(error).__name__)

    async def start(self):
        if not security.live_activity_push_enabled() or (self.task and not self.task.done()):
            return
        try:
            self.apns.provider_token()
        except Exception as error:
            # A bad key must not stop the API. Only the type: the text can quote the key.
            logger.warning("Live Activity pushes are off: APNs settings missing or invalid (%s)", type(error).__name__)
            return
        self.watch()
        self.loop = asyncio.get_running_loop()
        self.task = asyncio.create_task(self.run(), name="baby-live-activity-worker")

    def forget_changes(self, session):
        session.info.pop(OWED, None)
        super().forget_changes(session)

    async def stop(self):
        await super().stop()
        await self.apns.aclose()

    async def tick(self):
        pushes = await self.claim()
        if pushes:
            results = await asyncio.gather(*(self.apns.send(push) for push in pushes))
            await self.settle(list(zip(pushes, results)))
        return bool(pushes)

    @staticmethod
    def entitled(moment):
        """The token's owner is still in its space, and its phone's care token is live and bound as the token is."""
        table, member, credential = BabyLiveActivityToken, BabySpaceMember, BabyCareCredential
        return (
            select(member.space_id).where(member.space_id == table.space_id, member.app_user_id == table.app_user_id,
                                          member.status == "active").exists(),
            select(credential.id).where(
                credential.app_user_id == table.app_user_id, credential.installation_hash == table.installation_hash,
                credential.space_id == table.space_id, credential.child_id == table.child_id,
                credential.generation == table.generation, credential.revoked_at.is_(None),
                credential.expires_at > moment).exists(),
        )

    async def claim(self):
        """Lease the tokens owed a push, each with its feed as committed now. Tokens no longer entitled go."""
        table, moment, lease, pushes = BabyLiveActivityToken, now(), uuid4(), []
        async with self.transaction() as db:
            if not await tokens_available(db):
                return []
            entitled = self.entitled(moment)
            await db.execute(delete(table).where(or_(table.expires_at <= moment, *(~test for test in entitled)))
                             .execution_options(synchronize_session=False))
            for token, record in (await db.execute(
                select(table, BabyRecord).join(BabyRecord, BabyRecord.id == table.record_id)
                .where(table.sent_revision < BabyRecord.revision, table.retry_at <= moment, *entitled)
                .order_by(table.retry_at, table.id).limit(CLAIM_SIZE).with_for_update(of=table, skip_locked=True)
            )).all():
                try:
                    payload, final = push_payload(token, record, moment)
                except Exception as error:
                    # One unreadable feed mustn't hold up the rest.
                    logger.warning("Live Activity push not prepared: %s", type(error).__name__)
                    token.sent_revision, token.lease_token = record.revision, None
                    continue
                if token.attempt_revision != record.revision:  # A new change gets a fresh set of tries.
                    token.attempts, token.attempt_revision = 0, record.revision
                token.attempts, token.retry_at, token.lease_token = token.attempts + 1, moment + LEASE, lease
                pushes.append(Push(token.id, token.push_token, token.apns_environment, record.revision,
                                   token.attempts, payload, final, lease))
            await db.commit()
        return pushes

    async def settle(self, results):
        """Only for the token each push went to, under the claim that sent it: one rotated meanwhile is still owed its
        own, and one claimed again after this lease ran out belongs to that claim."""
        table, moment = BabyLiveActivityToken, now()
        async with self.transaction() as db:
            for push, (state, reason, wait) in results:
                if state != "sent":
                    logger.warning("Live Activity push %s: %s", state, reason)
                mine = (table.id == push.id, table.push_token == push.token, table.lease_token == push.lease)
                if state == "gone" or (state == "sent" and push.final):
                    await db.execute(delete(table).where(*mine))
                elif state == "retry" and (push.final or push.attempts < MAX_ATTEMPTS):
                    seconds = backoff_seconds(push.attempts, wait)
                    await db.execute(update(table).where(*mine).values(
                        retry_at=moment + timedelta(seconds=seconds), lease_token=None))
                else:
                    # Taken, or given up on until the feed changes again. Never back to an older revision.
                    await db.execute(update(table).where(*mine).values(
                        sent_revision=func.greatest(table.sent_revision, push.revision), attempts=0,
                        retry_at=moment + SPACING, lease_token=None))
            await db.commit()

    async def next_delay(self):
        table = BabyLiveActivityToken
        async with self.sessions() as db:
            if not await tokens_available(db):
                return IDLE_SECONDS
            due = await db.scalar(select(func.min(table.retry_at)).join(BabyRecord, BabyRecord.id == table.record_id)
                                  .where(table.sent_revision < BabyRecord.revision))
            if due is None:
                return WATCH_SECONDS if await db.scalar(select(table.id).limit(1)) else IDLE_SECONDS
        return min(max((due - now()).total_seconds(), 0.1), WATCH_SECONDS)


baby_live_activity_worker = LiveActivityWorker()
