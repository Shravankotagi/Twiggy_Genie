from __future__ import annotations

import re
from datetime import UTC, datetime
from zoneinfo import ZoneInfo

_IST = ZoneInfo("Asia/Kolkata")
_HOURS_RE = re.compile(r"^(\d{2}):(\d{2})-(\d{2}):(\d{2})$")


def is_within_open_hours_ist(open_hours: str, now_utc: datetime | None = None) -> bool:
    """Evaluate HH:MM-HH:MM window (including overnight like 18:00-02:00) in Asia/Kolkata."""
    match = _HOURS_RE.match(open_hours.strip())
    if not match:
        return True
    sh, sm, eh, em = (int(match.group(i)) for i in range(1, 5))
    start_min = sh * 60 + sm
    end_min = eh * 60 + em
    ref = now_utc or datetime.now(UTC)
    if ref.tzinfo is None:
        ref = ref.replace(tzinfo=UTC)
    ist_dt = ref.astimezone(_IST)
    cur_min = ist_dt.hour * 60 + ist_dt.minute

    if start_min == end_min:
        return True
    if start_min < end_min:
        return start_min <= cur_min < end_min
    return cur_min >= start_min or cur_min < end_min


def is_restaurant_open_now(
    *,
    is_open: bool,
    open_hours: str,
    enforce_open_hours: bool,
    now_utc: datetime | None = None,
) -> bool:
    """Check whether a restaurant is open right now."""
    if not is_open:
        return False
    if not enforce_open_hours:
        return True
    return is_within_open_hours_ist(open_hours, now_utc)
