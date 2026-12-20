"""Optional Baby-only native capabilities (share intake, widget care) and durable capture receipts."""

from sqlalchemy import BigInteger, Column, DateTime, ForeignKey, Integer, String, UniqueConstraint
from sqlalchemy.dialects.postgresql import JSONB, UUID

from app.domains.baby.models import Base, identifier, owner, space_column


class BabyShareCredential(Base):
    __tablename__ = "baby_share_credentials"
    id = identifier()
    app_user_id = owner()
    space_id = space_column()
    change_seq = Column(BigInteger)
    generation = Column(Integer, nullable=False)
    installation_hash = Column(String(64), nullable=False)
    token_hash = Column(String(64), nullable=False, unique=True)
    expires_at = Column(DateTime(timezone=True), nullable=False)
    revoked_at = Column(DateTime(timezone=True))
    __table_args__ = (
        UniqueConstraint(
            "app_user_id", "generation", "installation_hash", name="uq_baby_share_installation"
        ),
    )


class BabyShareCapture(Base):
    __tablename__ = "baby_share_captures"
    id = identifier()
    app_user_id = owner()
    space_id = space_column()
    change_seq = Column(BigInteger)
    generation = Column(Integer, nullable=False)
    creation_hash = Column(String(64), nullable=False)
    request = Column(JSONB, nullable=False)
    record_id = Column(UUID(as_uuid=True), nullable=False)
    status = Column(String(16), nullable=False)
    last_attempt_at = Column(DateTime(timezone=True))
    created_at = Column(DateTime(timezone=True), nullable=False)


class BabyCareCredential(Base):
    """A widget's care token (migration 068). No change_seq: it never syncs to clients."""
    __tablename__ = "baby_care_credentials"
    id = identifier()
    app_user_id = owner()
    space_id = space_column()
    space_id.nullable = False
    child_id = Column(UUID(as_uuid=True), ForeignKey("baby_children.id", ondelete="CASCADE"), nullable=False)
    generation = Column(Integer, nullable=False)
    installation_hash = Column(String(64), nullable=False)
    token_hash = Column(String(64), nullable=False, unique=True)
    scope = Column(String(160), nullable=False)
    issued_at = Column(DateTime(timezone=True), nullable=False)
    expires_at = Column(DateTime(timezone=True), nullable=False)
    last_used_at = Column(DateTime(timezone=True))
    revoked_at = Column(DateTime(timezone=True))
    __table_args__ = (
        UniqueConstraint("app_user_id", "installation_hash", name="uq_baby_care_credential_installation"),
    )


class BabyLiveActivityToken(Base):
    """One phone's ActivityKit push token for one feed's card, and the last revision it got (migration 080)."""
    __tablename__ = "baby_live_activity_tokens"
    id = identifier()
    app_user_id = owner()
    installation_hash = Column(String(64), nullable=False)
    space_id = space_column()
    space_id.nullable = False
    child_id = Column(UUID(as_uuid=True), ForeignKey("baby_children.id", ondelete="CASCADE"), nullable=False)
    generation = Column(Integer, nullable=False)
    record_id = Column(UUID(as_uuid=True), ForeignKey("baby_records.id", ondelete="CASCADE"), nullable=False)
    push_token = Column(String(512), nullable=False)
    apns_environment = Column(String(10), nullable=False)
    created_at = Column(DateTime(timezone=True), nullable=False)
    updated_at = Column(DateTime(timezone=True), nullable=False)
    expires_at = Column(DateTime(timezone=True), nullable=False)
    sent_revision = Column(Integer, nullable=False)
    attempts = Column(Integer, nullable=False, default=0)  # Tries at attempt_revision.
    attempt_revision = Column(Integer, nullable=False, default=0)
    retry_at = Column(DateTime(timezone=True), nullable=False)
    lease_token = Column(UUID(as_uuid=True))  # The claim that may settle it, so a late one can't.
    __table_args__ = (
        UniqueConstraint("app_user_id", "installation_hash", "record_id", name="uq_baby_live_activity_token"),
    )
