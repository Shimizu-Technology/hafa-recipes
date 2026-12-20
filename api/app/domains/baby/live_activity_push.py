"""Sends feed changes to other phones' Live Activities through APNs, after the commit that made them.

Nothing is queued per change: a token whose ``sent_revision`` isn't its feed's revision is owed the feed as it is now. So
a replayed tap sends nothing, a crash loses nothing, quick changes merge, and a late retry can't bring back an ended feed.
A claim holds a token for ``LEASE``, so two replicas never send for one activity at once and its pushes stay in order.
"""

import asyncio
import base64
import json
import logging
import re
from datetime import timedelta
from typing import NamedTuple
from uuid import UUID

import httpx
import jwt
from sqlalchemy import delete, func, select, update

from app.domains.baby import security
from app.domains.baby.lifecycle import now
from app.domains.baby.live_activities import push_payload, tokens_available
from app.domains.baby.models import BabyRecord
from app.domains.baby.push_worker import BabyPushWorker, retry_after_seconds
from app.domains.baby.share_models import BabyLiveActivityToken

logger = logging.getLogger("hafa.baby.live_activity")
HOSTS = {"production": "https://api.push.apple.com", "sandbox": "https://api.sandbox.push.apple.com"}
PROVIDER_TOKEN_AGE = timedelta(minutes=50)  # APNs refuses one over an hour old, or renewed within 20 minutes.
REQUEST_SECONDS = 10
LEASE = timedelta(seconds=30)  # Longer than a request can take.
SPACING = timedelta(seconds=1)  # An aps timestamp is whole seconds, so each of one activity's is later than the last.
EXPIRATION = timedelta(minutes=15)  # A phone offline longer gets the feed from its own sync.
MAX_ATTEMPTS = 6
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


class ApnsSender:
    def __init__(self, transport=None):
        # The transport itself, not an httpx client: a client logs each URL, and Sentry records it, and APNs puts the
        # device token in the URL.
        self.transport = transport or httpx.AsyncHTTPTransport(http2=True)
        self.signed, self.signed_at = None, None

    def provider_token(self):
        moment = now()
        if self.signed is None or moment - self.signed_at >= PROVIDER_TOKEN_AGE:
            settings = security.get_settings()
            key = settings.apns_private_key.get_secret_value().strip()
            if "BEGIN" not in key:
                key = base64.b64decode(key).decode()
            self.signed = jwt.encode({"iss": settings.apns_team_id, "iat": int(moment.timestamp())},
                                     key.replace("\\n", "\n"), algorithm="ES256", headers={"kid": settings.apns_key_id})
            self.signed_at = moment
        return self.signed

    async def send(self, push):
        """("sent" | "gone" | "retry" | "refused", a reason safe to log, seconds APNs asked to wait)."""
        request = httpx.Request(
            "POST", f"{HOSTS[push.environment]}/3/device/{push.token}", content=json.dumps(push.payload),
            headers={
                "authorization": f"bearer {self.provider_token()}", "apns-push-type": "liveactivity",
                "apns-topic": security.get_settings().apns_topic, "apns-priority": "10",
                "apns-expiration": str(int((now() + EXPIRATION).timestamp())),
            },
            extensions={"timeout": dict.fromkeys(("connect", "read", "write", "pool"), REQUEST_SECONDS)},
        )
        try:
            async with asyncio.timeout(REQUEST_SECONDS):
                response = await self.transport.handle_async_request(request)
                body = await response.aread()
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
        try:
            if any(isinstance(row, BabyLiveActivityToken) or (isinstance(row, BabyRecord) and row.kind == "feeding")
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

    async def tick(self):
        pushes = await self.claim()
        if pushes:
            results = await asyncio.gather(*(self.apns.send(push) for push in pushes))
            await self.settle(list(zip(pushes, results)))
        return bool(pushes)

    async def claim(self):
        """Lease the tokens owed a push, each with its feed as committed now."""
        table, moment, pushes = BabyLiveActivityToken, now(), []
        async with self.transaction() as db:
            if not await tokens_available(db):
                return []
            await db.execute(delete(table).where(table.expires_at <= moment))
            for token, record in (await db.execute(
                select(table, BabyRecord).join(BabyRecord, BabyRecord.id == table.record_id)
                .where(table.sent_revision != BabyRecord.revision, table.retry_at <= moment)
                .order_by(table.retry_at, table.id).limit(CLAIM_SIZE).with_for_update(of=table, skip_locked=True)
            )).all():
                try:
                    payload, final = push_payload(token, record, moment)
                except Exception as error:
                    # One unreadable feed mustn't hold up the rest.
                    logger.warning("Live Activity push not prepared: %s", type(error).__name__)
                    token.sent_revision = record.revision
                    continue
                token.attempts, token.retry_at = token.attempts + 1, moment + LEASE
                pushes.append(Push(token.id, token.push_token, token.apns_environment, record.revision,
                                   token.attempts, payload, final))
            await db.commit()
        return pushes

    async def settle(self, results):
        """Only for the token each push went to: one rotated meanwhile is still owed its own."""
        table, moment = BabyLiveActivityToken, now()
        async with self.transaction() as db:
            for push, (state, reason, wait) in results:
                if state != "sent":
                    logger.warning("Live Activity push %s: %s", state, reason)
                mine = (table.id == push.id, table.push_token == push.token)
                if state == "gone" or (state == "sent" and push.final):
                    await db.execute(delete(table).where(*mine))
                elif state == "retry" and push.attempts < MAX_ATTEMPTS:
                    seconds = min(max(2 ** push.attempts, wait or 0), MAX_BACKOFF_SECONDS)
                    await db.execute(update(table).where(*mine).values(retry_at=moment + timedelta(seconds=seconds)))
                else:
                    # Taken, or given up on until the feed changes again.
                    await db.execute(update(table).where(*mine).values(
                        sent_revision=push.revision, attempts=0, retry_at=moment + SPACING))
            await db.commit()

    async def next_delay(self):
        table = BabyLiveActivityToken
        async with self.sessions() as db:
            if not await tokens_available(db):
                return IDLE_SECONDS
            due = await db.scalar(select(func.min(table.retry_at)).join(BabyRecord, BabyRecord.id == table.record_id)
                                  .where(table.sent_revision != BabyRecord.revision))
            if due is None:
                return WATCH_SECONDS if await db.scalar(select(table.id).limit(1)) else IDLE_SECONDS
        return min(max((due - now()).total_seconds(), 0.1), WATCH_SECONDS)


baby_live_activity_worker = LiveActivityWorker()
