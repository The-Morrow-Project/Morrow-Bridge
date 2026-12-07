"""Explicit negative consent stays negative after polite qualifiers.

F1: consent now requires an explicit affirmative, not merely the absence
of a leading denial. A hesitant, questioning, or deferring reply is
refused at every gate, even when it also says "sure" or "ok".
"""

import random
import string

import pytest

from config.consent import explicit_approval, explicit_nonapproval

HEDGES = [
    "Let me think about it",
    "Well, I'm not sure",
    "Hold on",
    "Wait",
    "I don't know",
    "What would that delete?",
    "Fine, go ahead I guess",
    "Not yet",
    "Not now",
    "Later",
    "Maybe",
    "Should I do that?",
    "What will this change?",
    "Does this delete it?",
    "I guess",
    "Let me think",
    "Not right now",
    "Hmm, hold on a moment",
    "Sure, but wait",
    "Yes? What will it delete?",
]

# A negative list cannot name every contraction or condition, so the
# whitelist must refuse these outright. Kept separate so the intent is
# explicit in a failed case.
ADVERSARIAL = [
    "dont do it",
    "never do it",
    "nevermind, go ahead",
    "yes, but only section 2",
    "yes if the title stays",
    "ok, except the rubric",
    "yes delete it but keep the rubric",
    "do it instead next week",
    "sure, after lunch",
    "yeah right",
    # A reply that restates a different change is not consent to this one.
    "Yes, rename the Week 1 page title.",
    # A bare action verb with its own object is not generic consent.
    "yes, delete the course",
    "yes, remove the course",
    "yes, create a page",
    "yes, replace the page",
    "yes, delete the page",
    "yes, replace them",
]

YESES = [
    "Yes",
    "Yes, delete it",
    "Sounds good, go for it",
    "Yeah, do it",
    "Yep",
    "OK",
    "Okay, proceed",
    "Sure, make the change",
    "I approve",
    "Approved",
    "Go ahead",
    "Confirm",
    "Yes, remove it",
    "Go for it",
    "Sure, sounds good",
    # Valid edit-grant phrases.
    "use edit mode",
    "turn on edit mode",
    "use edit mode here",
    "use edit mode for this conversation",
    "Yes, use edit mode for my courses",
    # Action phrases with their object attached.
    "delete it",
    "remove it",
    "Yes, create that page exactly as shown",
    "yes, delete that page",
    "Yes, clear and replace them",
    "Absolutely, yes. Delete it.",
    "Definitely, yes.",
    "Certainly, yes.",
]


@pytest.mark.parametrize("reply", [
    "No", "not sure", "Maybe", "don't approve", "I don't approve",
    "Please don't delete it", "Please don’t delete it",
    "Please, do not delete it", "Please not now",
    "I do not want this deleted", "I don't want this deleted",
    "Absolutely not", "Definitely no", "Certainly not",
    '  "Please, absolutely not"  ',
    "Ｐｌｅａｓｅ ｄｏｎ’ｔ ｄｅｌｅｔｅ ｉｔ",
])
def test_clear_denial_and_uncertainty_are_not_approval(reply):
    assert explicit_nonapproval(reply)
    assert not explicit_approval(reply)


@pytest.mark.parametrize("reply", HEDGES)
def test_hedges_questions_and_deferrals_are_not_approval(reply):
    assert not explicit_approval(reply)


@pytest.mark.parametrize("reply", ADVERSARIAL)
def test_apostrophe_free_negations_and_conditional_yeses_refuse(reply):
    assert explicit_approval(reply) is False


def test_conditional_and_contraction_adversarial_set_all_refuse():
    accepted = [reply for reply in ADVERSARIAL if explicit_approval(reply)]
    assert accepted == []


@pytest.mark.parametrize("reply", YESES)
def test_real_yeses_are_approval(reply):
    assert explicit_approval(reply)
    assert not explicit_nonapproval(reply)


def test_approval_implies_not_a_denial():
    """Property: whatever explicit_approval accepts, explicit_nonapproval
    does not call a denial. Checked over the corpus and seeded noise."""
    rng = random.Random(20261206)
    corpus = HEDGES + ADVERSARIAL + YESES
    alphabet = string.ascii_letters + " '?,.!" + "yesnotholdwaitlater"
    for _ in range(2000):
        corpus.append("".join(rng.choice(alphabet)
                              for _ in range(rng.randint(0, 40))))
    for reply in corpus:
        if explicit_approval(reply):
            assert not explicit_nonapproval(reply), reply


# ---------------------------------------------------------------------------
# The six gates. The 20 refusals above must refuse at each cheap gate;
# the destructive-confirmation gate is exercised end to end in
# dispatch/test_review_approval_boundary.py.
# ---------------------------------------------------------------------------

def _minted_record():
    from dispatch.admission import mint_approval
    entry = {"manifest": "morrow-catalog-v1", "name": "canvas_delete_page",
             "provider": "canvas", "effects": "write",
             "request": {"method": "DELETE",
                         "url": "{canvas_base}/api/v1/courses/{course_id}"
                                "/pages/{url_or_id}"}}
    return mint_approval(entry, {"course_id": "1", "url_or_id": "week-1"},
                         "https://school.instructure.com")


@pytest.mark.parametrize("reply", HEDGES)
def test_sign_approval_refuses_a_hedged_action_reply(reply):
    from dispatch.admission import sign_approval
    with pytest.raises(ValueError):
        sign_approval(_minted_record(), reply, channel="educator-chat")


@pytest.mark.parametrize("reply", HEDGES)
def test_sign_approval_refuses_a_hedged_identity_reply(reply):
    from dispatch.admission import sign_approval
    with pytest.raises(ValueError):
        sign_approval(
            _minted_record(), "Yes, delete it", channel="educator-chat",
            resolved_identities=[{"token": "learner_x",
                                  "displayed_as": "Student A"}],
            identity_authorization=reply)


@pytest.mark.parametrize("reply", HEDGES)
def test_request_edit_grant_refuses_a_hedged_reply(reply):
    from modes import state as mode_state
    from modes.errors import ModeSelfGrantRefused
    with pytest.raises(ModeSelfGrantRefused):
        mode_state.request_edit_grant(
            "muse:consent-test@school.edu", scope_type="conversation",
            conversation_id="conv-consent",
            educator_confirmation={
                "by": "educator", "authorization": reply,
                "channel": "educator-chat"})


@pytest.mark.parametrize("reply", HEDGES)
def test_reauth_approve_op_refuses_a_hedged_reply(reply):
    from reauth import state_machine as rsm
    with pytest.raises(ValueError):
        rsm.approve_op("00000000-0000-4000-8000-000000000000", reply)


@pytest.mark.parametrize("reply", HEDGES)
def test_reauth_approve_all_refuses_a_hedged_reply(reply):
    from reauth import state_machine as rsm
    with pytest.raises(ValueError):
        rsm.approve_all_awaiting(reply)


@pytest.mark.parametrize("reply", [
    "Yes, thanks",
    "Yes, thank you",
    "Go ahead now",
    "Yes, please and thank you",
])
def test_explicit_approval_accepts_polite_fillers(reply):
    from config.consent import explicit_approval, explicit_nonapproval
    assert explicit_approval(reply) is True
    assert explicit_nonapproval(reply) is False


@pytest.mark.parametrize("reply", [
    "absolutely, delete that page and the course",
    "yes, delete it and the course",
])
def test_filler_leak_is_accepted_only_for_the_minted_op(reply):
    """Pass 13 boundary: a trailing "and the course" is filler, so these
    replies are accepted. That is safe because the signed approval record
    binds the minted op digest: the reply approves the operation that was
    shown, not a new target the words mention. Pinned so a future change
    does not silently start refusing them, and paired with the executor
    test that proves only the reviewed op is sent."""
    from config.consent import explicit_approval, explicit_nonapproval
    assert explicit_approval(reply) is True
    assert explicit_nonapproval(reply) is False


def test_learner_token_double_ask_fails_closed():
    """Pass 13: a learner-identity schedule needs its own separate yes.

    The action authorization ("Yes, delete it") never covers the
    identity schedule. sign_approval asks a second time for "an explicit
    yes to the shown identities" and refuses when that citation is
    missing or is not an explicit yes. This deliberate double ask is
    fail-closed, not a bug: it forces the FERPA-consequential identity
    half to be confirmed on its own.
    """
    from dispatch.admission import sign_approval
    identities = [{"token": "lrn_0123456789abcdef0123",
                   "displayed_as": "Student A"}]
    with pytest.raises(ValueError) as missing:
        sign_approval(_minted_record(), "Yes, delete it",
                      channel="educator-chat",
                      resolved_identities=identities,
                      identity_authorization=None)
    assert "shown identities" in str(missing.value)
    with pytest.raises(ValueError):
        sign_approval(_minted_record(), "Yes, delete it",
                      channel="educator-chat",
                      resolved_identities=identities,
                      identity_authorization="maybe later")
    signed = sign_approval(_minted_record(), "Yes, delete it",
                           channel="educator-chat",
                           resolved_identities=identities,
                           identity_authorization="Yes, confirm")
    assert signed["identity_authorization"] == "Yes, confirm"
