"""Report what an imported workspace is missing, and normalise status spellings.

The Google Sheet is edited by hand, so the same status arrives spelled two ways
("New Lead" / "new lead") and placeholder text ("Status not supplied") arrives as if
it were a status. A report that groups by status is wrong until those agree, so this
script folds each group onto the spelling the majority of its rows already use.

It never invents a follow-up date, a price or an address: deciding those needs the
seller's own words. It prints the gaps and only rewrites status spellings.

Usage:
    python scripts/tidy_workspace.py             # report only, changes nothing
    python scripts/tidy_workspace.py --apply     # normalise status spellings
"""

from __future__ import annotations

import argparse
import os
import sys
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
os.chdir(ROOT)

# Text the sheet carries when a person left the cell empty. It is an absence, not a status.
PLACEHOLDERS = {
    "status not supplied",
    "not supplied",
    "no status",
    "n/a",
    "na",
    "none",
    "unknown",
    "-",
    "--",
    "",
}


def _key(value: str) -> str:
    return " ".join(value.split()).lower()


def canonical_statuses(values: list[str]) -> dict[str, str]:
    """Map each spelling to the spelling most of its rows use, case-insensitively.

    A group that only ever appeared in one spelling keeps that spelling unless it is
    written entirely in lower or upper case, which is folded to title case for
    readability. Placeholders map to an empty string (clear the field).
    """
    groups: dict[str, Counter] = defaultdict(Counter)
    for value in values:
        text = " ".join((value or "").split())
        if not text:
            continue
        groups[_key(text)][text] += 1
    mapping: dict[str, str] = {}
    for group in groups.values():
        chosen, count = None, -1
        for variant, votes in group.items():
            if votes > count:
                chosen, count = variant, votes
        assert chosen is not None
        if count == 1 and chosen.isalpha() and (chosen.islower() or chosen.isupper()):
            chosen = chosen.title()
        for variant in group:
            mapping[variant] = chosen
    for placeholder in PLACEHOLDERS:
        mapping.setdefault(placeholder, "")
    return mapping


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Report workspace gaps and normalise status spellings"
    )
    parser.add_argument(
        "--apply",
        action="store_true",
        help="Write the normalised spellings; without it nothing is changed",
    )
    args = parser.parse_args(argv)

    from sqlalchemy import select

    from app.db import SessionLocal
    from app.models import Lead, Property

    with SessionLocal() as db:
        leads = db.scalars(select(Lead)).all()
        if not leads:
            print("This database has no leads yet. Import a sheet in Import Center first.")
            return 1
        mapping = canonical_statuses([lead.source_status or "" for lead in leads])

        changes = []
        for lead in leads:
            current = lead.source_status or ""
            incoming = mapping.get(current, current)
            if incoming != current:
                changes.append((lead, current, incoming))

        total = len(leads)
        no_followup = [lead for lead in leads if lead.next_followup_at is None]
        no_property = [lead for lead in leads if not lead.properties]
        no_price = [
            lead
            for lead in leads
            if lead.properties and all(prop.asking_price is None for prop in lead.properties)
        ]
        phones: dict[str, list[int]] = defaultdict(list)
        for lead in leads:
            if lead.primary_phone:
                phones[lead.primary_phone].append(lead.id)
        shared_phones = {phone: ids for phone, ids in phones.items() if len(ids) > 1}

        properties = db.scalars(select(Property)).all()
        thin_properties = [
            prop for prop in properties if not (prop.city and prop.state)
        ]

        print("Workspace report")
        print(f"  seller leads                {total}")
        print(f"  properties                  {len(properties)}")
        print()
        print("Needs a person (nothing is invented here)")
        print(f"  no follow-up date           {len(no_followup)}")
        print(f"  no property linked          {len(no_property)}")
        print(f"  every property unpriced     {len(no_price)}")
        print(f"  property without city/state {len(thin_properties)}")
        print(f"  phone shared by 2+ leads    {len(shared_phones)}")
        for phone, ids in shared_phones.items():
            print(f"      {phone}: leads {', '.join(f'#{i}' for i in ids)}")
        print()
        print("Status spellings")
        if not changes:
            print("  every status already has one spelling")
        else:
            summary: dict[str, list[str]] = defaultdict(list)
            for _lead, current, incoming in changes:
                summary[f"{current or '(blank)'} -> {incoming or '(cleared)'}"].append(
                    str(_lead.id)
                )
            for label, ids in summary.items():
                print(f"  {label}: {len(ids)} lead(s) — {', '.join(ids)}")

        if args.apply and changes:
            for lead, _current, incoming in changes:
                lead.source_status = incoming or None
            db.commit()
            print()
            print(f"Applied {len(changes)} status spelling change(s).")
        elif changes:
            print()
            print("Run again with --apply to write those spellings. Nothing was changed now.")
        else:
            print()
            print("Nothing to write.")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
