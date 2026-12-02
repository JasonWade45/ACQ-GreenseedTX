"""The team's Google Sheet, read as a reviewed import.

The seller pipeline really lives in a Google Sheet that is edited by hand. This module
reads that sheet through Google's public CSV export, finds the real header row under the
title banner, and turns the wide grid into the canonical columns this application already
imports -- so the operator reviews the sheet in Import Center instead of retyping it.

Reading only. Writing back needs OAuth credentials, which never live in this repository;
``push_underwriting`` therefore goes through an Apps Script webhook the owner controls.

Nothing here contacts a seller or writes to a lead. A fetched row is only ever a preview
until a person approves the import batch.
"""

from __future__ import annotations

import csv
import io
import json
import re
from datetime import datetime, timezone
from urllib.error import HTTPError, URLError
from urllib.parse import quote
from urllib.request import Request, urlopen

CSV_URL = "https://docs.google.com/spreadsheets/d/{sheet_id}/gviz/tq?tqx=out:csv&sheet={tab}"
SHEET_ID = re.compile(r"^[A-Za-z0-9_-]{20,120}$")
MAX_ROWS = 5000
MAX_COLUMNS = 60
TIMEOUT_SECONDS = 20

# Source header -> the label this application's importer already recognises. Matching is
# on letters and digits only, so "Lead Manager Status" and "lead_manager_status" agree.
CANONICAL = {
    "sellername": "Full name",
    "fullname": "Full name",
    "ownername": "Full name",
    "name": "Full name",
    "phonenumber": "Phone number",
    "phone": "Phone number",
    "sellerphone": "Phone number",
    "propertyaddress": "Property street address",
    "address": "Property street address",
    "askingprice": "Asking price",
    "price": "Asking price",
    "leadmanagerstatus": "Lead status",
    "acquisitionstatus": "Lead status",
    "status": "Lead status",
    "nextfollowup": "Follow-up date",
    "nextfollowupdate": "Follow-up date",
}

# Everything else worth keeping is folded into one Notes column, labelled, so no detail
# from the sheet is silently dropped on the way into a lead profile.
NOTE_COLUMNS = {
    "propertycondition": "Condition",
    "closingtimeline": "Closing timeline",
    "reasonforselling": "Reason for selling",
    "leadmanagernotes": "Lead manager notes",
    "followupaction": "Follow-up action",
    "detailedsituationnotes": "Situation notes",
    "aiorganizedsummary": "AI summary",
    "acquisitionnotes": "Acquisition notes",
    "propertyaccess": "Property access",
    "accessdetailsnotes": "Access details",
}

FINAL_ORDER = [
    "Full name",
    "Phone number",
    "Property street address",
    "Asking price",
    "Lead status",
    "Follow-up date",
    "Notes",
]


class SheetError(Exception):
    """A problem the operator can act on: wrong id, no header row, unreachable sheet."""


def sheet_id_from(value: str) -> str:
    """Accept either the bare id or any docs.google.com URL the owner pasted."""
    text = (value or "").strip()
    match = re.search(r"/spreadsheets/d/([A-Za-z0-9_-]{20,120})", text)
    if match:
        return match.group(1)
    if SHEET_ID.match(text):
        return text
    raise SheetError("The sheet link does not look like a Google Sheets URL or id")


def _alnum(value: str) -> str:
    return re.sub(r"[^a-z0-9]", "", (value or "").lower())


def _column_letter(index: int) -> str:
    letter = ""
    index += 1
    while index:
        index, remainder = divmod(index - 1, 26)
        letter = chr(65 + remainder) + letter
    return letter


def fetch_tab(sheet_id: str, tab: str) -> list[list[str]]:
    """Read one tab as a grid of text cells through the public CSV export."""
    tab = (tab or "").strip()
    if not tab or len(tab) > 100:
        raise SheetError("Choose a tab name of at most 100 characters")
    url = CSV_URL.format(sheet_id=sheet_id_from(sheet_id), tab=quote(tab, safe=""))
    request = Request(url, headers={"User-Agent": "ACQ-workspace/1.7 (sheet import)"})
    try:
        with urlopen(request, timeout=TIMEOUT_SECONDS) as response:
            body = response.read(12 * 1024 * 1024)
            status = response.status
    except HTTPError as exc:
        if exc.code in {400, 401, 403, 404}:
            raise SheetError(
                "Google refused the read. Share the sheet as 'Anyone with the link - Viewer', "
                "or check the tab name."
            ) from exc
        raise SheetError(f"Google returned HTTP {exc.code} for this sheet") from exc
    except (URLError, TimeoutError) as exc:
        raise SheetError("The sheet could not be reached from this machine") from exc
    if status != 200:
        raise SheetError(f"Google returned HTTP {status} for this sheet")
    text = body.decode("utf-8-sig", errors="replace")
    reader = csv.reader(io.StringIO(text))
    grid = []
    for index, row in enumerate(reader):
        if index >= MAX_ROWS:
            raise SheetError(f"The tab has more than {MAX_ROWS} rows; split it first")
        if len(row) > MAX_COLUMNS:
            raise SheetError(f"The tab has more than {MAX_COLUMNS} columns; hide the empty ones")
        grid.append([(cell or "").strip() for cell in row])
    return grid


def find_header(grid: list[list[str]]) -> int | None:
    """The real header row, under the title banner the sheet keeps at the top."""
    for index, row in enumerate(grid[:20]):
        keys = {_alnum(cell) for cell in row if cell}
        if len(keys) < 3:
            continue
        if keys & {"sellername", "ownername", "propertyaddress", "phonenumber", "fullname"}:
            return index
    best, best_score = None, 0
    for index, row in enumerate(grid[:20]):
        filled = [cell for cell in row if cell]
        if len(filled) < 3:
            continue
        # A header row is mostly short labels, not sentences and not numbers.
        score = sum(
            1
            for cell in filled
            if len(cell) <= 40 and not re.fullmatch(r"[$,\d.\s]+", cell)
        )
        if score > best_score:
            best, best_score = index, score
    return best


def build_table(grid: list[list[str]]) -> tuple[list[str], list[dict[str, str]], int]:
    """Return (headers, records, header_row_number) with canonical column labels."""
    if not grid:
        raise SheetError("The tab is empty")
    start = find_header(grid)
    if start is None:
        raise SheetError("No header row was found in the first 20 rows")
    raw_headers = grid[start]
    data = grid[start + 1 :]

    labels: list[str] = []
    seen: set[str] = set()
    for index, raw in enumerate(raw_headers):
        label = raw or f"Column {_column_letter(index)}"
        candidate, suffix = label, 2
        while candidate.lower() in seen:
            candidate = f"{label} ({suffix})"
            suffix += 1
        seen.add(candidate.lower())
        labels.append(candidate)

    columns: list[tuple[int, str, list[str]]] = []
    for index, label in enumerate(labels):
        values = [row[index] if index < len(row) else "" for row in data]
        if any(value for value in values):
            columns.append((index, label, values))

    kept: list[tuple[str, list[str]]] = []
    notes: list[tuple[str, list[str]]] = []
    used: set[str] = set()
    for _, label, values in columns:
        key = _alnum(label)
        target = CANONICAL.get(key)
        if target and target not in used:
            kept.append((target, values))
            used.add(target)
        elif key in NOTE_COLUMNS or target:
            notes.append((NOTE_COLUMNS.get(key, label), values))
        else:
            kept.append((label, values))

    if notes:
        joined = []
        for row_index in range(len(data)):
            lines = [
                f"{name}: {values[row_index]}"
                for name, values in notes
                if row_index < len(values) and values[row_index]
            ]
            joined.append("\n".join(lines))
        kept.append(("Notes", joined))

    ordered = [item for name in FINAL_ORDER for item in kept if item[0] == name]
    ordered += [item for item in kept if item[0] not in FINAL_ORDER]
    headers = [name for name, _ in ordered]

    records = []
    for row_index in range(len(data)):
        record = {name: values[row_index] for name, values in ordered if row_index < len(values)}
        if not any(value.strip() for value in record.values()):
            continue
        for name, cleaner in (("Asking price", _clean_price), ("Follow-up date", clean_date)):
            if name not in record:
                continue
            raw = record[name].strip()
            cleaned = cleaner(raw)
            if raw and not cleaned:
                record["Notes"] = "\n".join(
                    part for part in (record.get("Notes", ""), f"{name} (sheet): {raw}") if part
                )
            record[name] = cleaned
        records.append(record)
    return headers, records, start + 1


DATE_FORMATS = (
    "%Y-%m-%d",
    "%m/%d/%Y",
    "%m/%d/%y",
    "%m-%d-%Y",
    "%d/%m/%Y",
    "%b %d, %Y",
    "%B %d, %Y",
)


def clean_date(value: str) -> str:
    """An ISO date, or an empty cell when the sheet holds a note instead of a date."""
    text = (value or "").strip()
    if not text:
        return ""
    for pattern in DATE_FORMATS:
        try:
            return datetime.strptime(text, pattern).date().isoformat()
        except ValueError:
            continue
    return ""


def parse_price(value: str) -> float | None:
    """Read "$150,000", "150k", " 220 " or "no ap" the way a person would."""
    text = (value or "").strip().lower()
    if not text:
        return None
    match = re.search(r"(\d+(?:\.\d+)?)\s*k\b", text)
    if match:
        return float(match.group(1)) * 1000
    digits = re.sub(r"[^0-9.]", "", text)
    if not digits:
        return None
    try:
        number = float(digits)
    except ValueError:
        return None
    return number if number > 0 else None


def _clean_price(value: str) -> str:
    """"150k" and "$250,000" become 150000 and 250000; "no ap" becomes blank."""
    price = parse_price(value)
    return str(int(round(price))) if price else ""


def summarize(records: list[dict[str, str]]) -> dict:
    prices = [parse_price(record.get("Asking price", "")) for record in records]
    known = [price for price in prices if price]
    urgent = 0
    for record in records:
        timeline = (record.get("Notes", "") or "").lower()
        if "immediate" in timeline or "< 14" in timeline or "< 30" in timeline:
            urgent += 1
    return {
        "leads": len(records),
        "with_asking_price": len(known),
        "average_asking_price": round(sum(known) / len(known), 2) if known else None,
        "total_asking_price": round(sum(known), 2) if known else None,
        "urgent_sellers": urgent,
    }


def pipeline_csv(headers: list[str], records: list[dict[str, str]]) -> bytes:
    """The sheet as a CSV the existing import pipeline already knows how to review."""
    buffer = io.StringIO()
    writer = csv.DictWriter(buffer, fieldnames=headers, extrasaction="ignore")
    writer.writeheader()
    for record in records:
        writer.writerow(record)
    return buffer.getvalue().encode("utf-8-sig")


def read_pipeline(sheet_id: str, tab: str) -> dict:
    grid = fetch_tab(sheet_id, tab)
    headers, records, header_row = build_table(grid)
    return {
        "sheet_id": sheet_id_from(sheet_id),
        "tab": tab,
        "header_row": header_row,
        "headers": headers,
        "leads": records,
        "summary": summarize(records),
        "fetched_at": datetime.now(timezone.utc).isoformat(),
    }


def underwriting(
    *,
    arv: float,
    repairs: float,
    asking: float | None,
    assignment_fee: float,
    mao_percent: float,
    cushion_percent: float,
) -> dict:
    """Layer 1 of the merged deal engine: one deterministic calculation, no model.

    MAO = ARV x rule - repairs - assignment fee. The opening offer sits a cushion below
    it; the walk-away is the MAO, because anything above it is the end buyer's profit.
    """
    buyer_price = arv * (mao_percent / 100.0) - repairs
    mao = round(buyer_price - assignment_fee)
    opening = round(mao * (1 - cushion_percent / 100.0))
    spread_at_asking = round(buyer_price - asking) if asking else None
    return {
        "arv": arv,
        "repairs": repairs,
        "asking": asking,
        "assignment_fee": assignment_fee,
        "mao_percent": mao_percent,
        "cushion_percent": cushion_percent,
        "mao": mao,
        "opening": opening,
        "target": mao,
        "walk_away": mao,
        "end_buyer_price": round(buyer_price),
        "asking_minus_mao": round(asking - mao) if asking else None,
        "spread_at_asking": spread_at_asking,
        "asking_below_mao": bool(asking and asking <= mao),
        "verdict": (
            "workable"
            if asking and asking <= mao
            else "negotiate"
            if asking and asking - mao <= 15000
            else "pass"
            if asking
            else "enter an asking price"
        ),
    }


def push_underwriting(webhook_url: str, payload: dict) -> dict:
    """Append one underwriting record through the owner's Apps Script webhook.

    A Google Sheet cannot be written without OAuth credentials. Rather than store a
    service-account key in the repository, the owner deploys a small Apps Script that
    appends the posted row; this function is the only outbound write in the module.
    """
    body = json.dumps(payload).encode("utf-8")
    request = Request(
        webhook_url,
        data=body,
        headers={"Content-Type": "application/json", "User-Agent": "ACQ-workspace/1.7"},
        method="POST",
    )
    try:
        with urlopen(request, timeout=TIMEOUT_SECONDS) as response:
            text = response.read(2000).decode("utf-8", errors="replace")
            status = response.status
    except HTTPError as exc:
        raise SheetError(f"The sheet webhook returned HTTP {exc.code}") from exc
    except (URLError, TimeoutError) as exc:
        raise SheetError("The sheet webhook could not be reached") from exc
    if status >= 300:
        raise SheetError(f"The sheet webhook returned HTTP {status}")
    return {"pushed": True, "response": text[:500]}
