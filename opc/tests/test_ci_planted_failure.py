"""PLANTED FAILURE for card ci-opc-pytest (T5). This file exists only on a throwaway commit that is reverted.

The opc ratchet must report one NEW FAILURE for it and the coordination-db job must fail.
"""


def test_planted_failure_is_not_in_the_baseline():
    assert False, "planted failure: the opc pytest ratchet must fail on this test"
