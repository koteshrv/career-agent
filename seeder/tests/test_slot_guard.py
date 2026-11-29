import asyncio, os, sys, tempfile
sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
os.environ["AI_USAGE_FILE"] = os.path.join(tempfile.mkdtemp(), "u.json")
os.environ["AI_DAILY_CAP"] = "3"; os.environ["AI_TPM_CAP"] = "100"
from extractor import ai_extractor as ax


def test_daily_cap_retires_slot_and_ledger_persists():
    pool = ax.SlotPool(api_keys=["k" * 10], models_config=[("m1", 500)])
    slot = pool.slots[0]
    for _ in range(3):
        pool.note_request(slot)
    assert asyncio.run(pool.acquire_slot(max_wait=1)) is None and slot.is_exhausted
    assert ax.UsageLedger().slots["kkkkkk|m1"]["requests"] == 3  # a new process sees the spend


def test_tpm_throttle_waits():
    pool = ax.SlotPool(api_keys=["k" * 10], models_config=[("m1", 500)])
    slot = pool.slots[0]
    pool.report_success(slot, 80, 5, 1.0)  # 80 in the last minute + an est. 80 more > cap 100
    assert pool._tpm_wait(slot) > 0
