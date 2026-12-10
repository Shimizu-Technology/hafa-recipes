"""What a Baby migration's docstring tells whoever rolls it back, since that's what they read first."""
import importlib


def test_068_says_to_revoke_every_care_token_before_a_code_rollback():
    """#895: code from before #892 erases without revoking, so the runbook's step is in the module too."""
    notes = importlib.import_module("migrations.068_add_baby_care_credentials").__doc__
    assert "before a code rollback past #892, revoke every live care token" in notes.lower()
    assert "UPDATE baby_care_credentials SET revoked_at = now() WHERE revoked_at IS NULL;" in notes
