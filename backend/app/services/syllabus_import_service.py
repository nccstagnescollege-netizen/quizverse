"""Syllabus Bulk Import service supporting CSV, Excel (.xlsx), and structured row imports."""

import csv
import io
import re
import uuid
from typing import Any, Dict, List, Optional, Tuple

from fastapi import HTTPException, status
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font, PatternFill
from sqlalchemy.orm import Session

from backend.app.models.academic import Chapter, Subject, Topic, Unit
from backend.app.models.auth_rbac import Admin
from backend.app.schemas.academic import (
    SyllabusBulkImportErrorItem,
    SyllabusBulkImportResponse,
    SyllabusBulkRow,
)
from backend.app.services.audit_service import log_audit_event
from backend.app.services.rbac_service import check_academic_scope

TEMPLATE_COLUMNS = [
    "unit_number",
    "unit_code",
    "unit_name",
    "unit_description",
    "chapter_number",
    "chapter_code",
    "chapter_name",
    "chapter_description",
    "topic_code",
    "topic_name",
    "topic_description",
]

HEADER_ALIASES = {
    "unit_no": "unit_number",
    "unit_num": "unit_number",
    "unit_#": "unit_number",
    "unit": "unit_name",
    "unit_title": "unit_name",
    "unit_desc": "unit_description",
    "chapter_no": "chapter_number",
    "chapter_num": "chapter_number",
    "chapter_#": "chapter_number",
    "chapter": "chapter_name",
    "chapter_title": "chapter_name",
    "chapter_desc": "chapter_description",
    "topic": "topic_name",
    "topic_title": "topic_name",
    "topic_desc": "topic_description",
}


def _clean_str(val: Any) -> Optional[str]:
    if val is None:
        return None
    s = str(val).strip()
    return s if s else None


def _parse_optional_int(val: Any) -> Optional[int]:
    s = _clean_str(val)
    if not s:
        return None
    try:
        num = int(float(s))
        return num if num >= 1 else None
    except (ValueError, TypeError):
        return None


def _normalize_header(raw: Any) -> str:
    s = re.sub(r"[^a-z0-9]+", "_", str(raw or "").strip().lower()).strip("_")
    return HEADER_ALIASES.get(s, s)


def _sample_rows(subject_code: str) -> List[List[Any]]:
    code = (subject_code or "CS101").strip().upper()
    return [
        [
            1,
            f"{code}-U1",
            "Foundations & Problem Solving",
            "Core introductory concepts",
            1,
            f"{code}-U1-CH1",
            "Intelligent Agents",
            "Agent architectures and environments",
            f"{code}-U1-CH1-T1",
            "PEAS Representation",
            "Performance, Environment, Actuators, Sensors",
        ],
        [
            1,
            f"{code}-U1",
            "Foundations & Problem Solving",
            "Core introductory concepts",
            1,
            f"{code}-U1-CH1",
            "Intelligent Agents",
            "Agent architectures and environments",
            f"{code}-U1-CH1-T2",
            "Rationality & Autonomy",
            "Rational agent decision criteria",
        ],
        [
            2,
            f"{code}-U2",
            "Search & Optimization",
            "Uninformed and heuristic search",
            1,
            f"{code}-U2-CH1",
            "Heuristic Search",
            "Informed pathfinding algorithms",
            f"{code}-U2-CH1-T1",
            "A* Search Algorithm",
            "Admissible and consistent heuristics",
        ],
    ]


def generate_syllabus_csv_template(subject_code: str = "CS101") -> str:
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(TEMPLATE_COLUMNS)
    for row in _sample_rows(subject_code):
        writer.writerow(row)
    return buf.getvalue()


def generate_syllabus_xlsx_template(subject_code: str = "CS101") -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "Syllabus"

    header_fill = PatternFill(start_color="1E293B", end_color="1E293B", fill_type="solid")
    header_font = Font(bold=True, color="FFFFFF")

    ws.append(TEMPLATE_COLUMNS)
    for col_idx, col_name in enumerate(TEMPLATE_COLUMNS, start=1):
        cell = ws.cell(row=1, column=col_idx)
        cell.fill = header_fill
        cell.font = header_font
        ws.column_dimensions[cell.column_letter].width = max(18, len(col_name) + 4)

    for row in _sample_rows(subject_code):
        ws.append(row)

    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


def parse_syllabus_upload_bytes(
    filename: str,
    content: bytes,
) -> Tuple[List[Tuple[int, SyllabusBulkRow]], List[SyllabusBulkImportErrorItem]]:
    """Parse CSV or XLSX syllabus upload into indexed rows with sparse unit/chapter carry-forward."""
    lower_name = (filename or "").lower()
    raw_records: List[Tuple[int, Dict[str, Any]]] = []

    if lower_name.endswith(".xlsx"):
        try:
            wb = load_workbook(io.BytesIO(content), read_only=True, data_only=True)
            ws = wb.active
            rows_iter = ws.iter_rows(values_only=True)
            header_row = next(rows_iter, None)
            if not header_row:
                return [], [SyllabusBulkImportErrorItem(row=1, message="Excel file is empty.")]
            headers = [_normalize_header(h) for h in header_row]
            for row_idx, values in enumerate(rows_iter, start=2):
                if values is None or all(_clean_str(v) is None for v in values):
                    continue
                rec = {
                    headers[idx]: values[idx]
                    for idx in range(min(len(headers), len(values)))
                    if headers[idx]
                }
                raw_records.append((row_idx, rec))
        except Exception as e:
            return [], [SyllabusBulkImportErrorItem(row=1, message=f"Invalid Excel (.xlsx) file: {e}")]
    elif lower_name.endswith(".csv"):
        decoded: Optional[str] = None
        for enc in ("utf-8-sig", "utf-8", "latin-1"):
            try:
                decoded = content.decode(enc)
                break
            except UnicodeDecodeError:
                continue
        if decoded is None:
            return [], [SyllabusBulkImportErrorItem(row=1, message="Unable to decode CSV file encoding.")]
        reader = csv.DictReader(io.StringIO(decoded))
        if not reader.fieldnames:
            return [], [SyllabusBulkImportErrorItem(row=1, message="CSV file has no header row.")]
        for row_idx, raw_row in enumerate(reader, start=2):
            rec = {_normalize_header(k): v for k, v in raw_row.items() if k}
            if all(_clean_str(v) is None for v in rec.values()):
                continue
            raw_records.append((row_idx, rec))
    else:
        return [], [
            SyllabusBulkImportErrorItem(
                row=1,
                message="Unsupported file format. Please upload a .csv or .xlsx file.",
            )
        ]

    parsed_rows: List[Tuple[int, SyllabusBulkRow]] = []
    errors: List[SyllabusBulkImportErrorItem] = []

    # Carry forward unit/chapter for grouped spreadsheets that leave parent columns blank on sub-rows
    last_unit: Dict[str, Any] = {}
    last_chapter: Dict[str, Any] = {}

    for row_idx, rec in raw_records:
        unit_name = _clean_str(rec.get("unit_name"))
        unit_code = _clean_str(rec.get("unit_code"))
        unit_number = _parse_optional_int(rec.get("unit_number"))
        unit_desc = _clean_str(rec.get("unit_description"))

        if unit_name:
            last_unit = {
                "unit_name": unit_name,
                "unit_code": unit_code,
                "unit_number": unit_number,
                "unit_description": unit_desc,
            }
            last_chapter = {}
        elif last_unit:
            unit_name = last_unit["unit_name"]
            unit_code = unit_code or last_unit.get("unit_code")
            unit_number = unit_number or last_unit.get("unit_number")
            unit_desc = unit_desc or last_unit.get("unit_description")
        else:
            errors.append(
                SyllabusBulkImportErrorItem(
                    row=row_idx,
                    message="Missing required 'unit_name'.",
                )
            )
            continue

        chapter_name = _clean_str(rec.get("chapter_name"))
        chapter_code = _clean_str(rec.get("chapter_code"))
        chapter_number = _parse_optional_int(rec.get("chapter_number"))
        chapter_desc = _clean_str(rec.get("chapter_description"))

        topic_name = _clean_str(rec.get("topic_name"))
        topic_code = _clean_str(rec.get("topic_code"))
        topic_desc = _clean_str(rec.get("topic_description"))

        if chapter_name:
            last_chapter = {
                "chapter_name": chapter_name,
                "chapter_code": chapter_code,
                "chapter_number": chapter_number,
                "chapter_description": chapter_desc,
            }
        elif topic_name and last_chapter:
            chapter_name = last_chapter["chapter_name"]
            chapter_code = chapter_code or last_chapter.get("chapter_code")
            chapter_number = chapter_number or last_chapter.get("chapter_number")
            chapter_desc = chapter_desc or last_chapter.get("chapter_description")
        elif topic_name and not chapter_name:
            errors.append(
                SyllabusBulkImportErrorItem(
                    row=row_idx,
                    message=f"Topic '{topic_name}' requires a 'chapter_name' on this row or a previous row in the same unit.",
                )
            )
            continue

        try:
            row_model = SyllabusBulkRow(
                unit_number=unit_number,
                unit_code=unit_code,
                unit_name=unit_name,
                unit_description=unit_desc,
                chapter_number=chapter_number,
                chapter_code=chapter_code,
                chapter_name=chapter_name,
                chapter_description=chapter_desc,
                topic_code=topic_code,
                topic_name=topic_name,
                topic_description=topic_desc,
            )
            parsed_rows.append((row_idx, row_model))
        except Exception as val_err:
            errors.append(SyllabusBulkImportErrorItem(row=row_idx, message=str(val_err)))

    return parsed_rows, errors


def _unique_auto_unit_code(db: Session, base_prefix: str, unit_num: int) -> str:
    candidate = f"{base_prefix}-U{unit_num}"[:64]
    suffix = 1
    while db.query(Unit.id).filter(Unit.unit_code == candidate).first() is not None:
        candidate = f"{base_prefix}-U{unit_num}-{suffix}"[:64]
        suffix += 1
    return candidate


def bulk_import_syllabus_hierarchy(
    db: Session,
    admin: Admin,
    subject_id: uuid.UUID,
    indexed_rows: List[Tuple[int, SyllabusBulkRow]],
    initial_errors: Optional[List[SyllabusBulkImportErrorItem]] = None,
) -> SyllabusBulkImportResponse:
    """Import/upsert Units, Chapters, and Topics for a given Subject safely in one transaction."""
    subject = db.query(Subject).filter(Subject.id == subject_id, Subject.status != "archived").first()
    if not subject:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Subject not found.")

    if not check_academic_scope(db, admin, subject_id=subject_id, strict_for_user_admin=True):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied: Subject is outside your assigned academic scope.",
        )

    existing_units = (
        db.query(Unit)
        .filter(Unit.subject_id == subject_id, Unit.status != "archived")
        .order_by(Unit.display_order)
        .all()
    )
    units_by_code: Dict[str, Unit] = {u.unit_code.upper(): u for u in existing_units if u.unit_code}
    units_by_name: Dict[str, Unit] = {u.unit_name.strip().lower(): u for u in existing_units}
    next_unit_num = max([u.unit_number for u in existing_units], default=0) + 1
    next_unit_order = max([u.display_order for u in existing_units], default=-1) + 1

    chapters_by_unit: Dict[uuid.UUID, Dict[str, Chapter]] = {}
    chapters_by_unit_name: Dict[uuid.UUID, Dict[str, Chapter]] = {}
    topics_by_chapter: Dict[uuid.UUID, Dict[str, Topic]] = {}
    topics_by_chapter_code: Dict[uuid.UUID, Dict[str, Topic]] = {}

    seen_unit_ids = set()
    reused_unit_ids = set()
    seen_chapter_ids = set()
    reused_chapter_ids = set()

    units_created = 0
    chapters_created = 0
    topics_created = 0
    topics_skipped = 0
    errors: List[SyllabusBulkImportErrorItem] = list(initial_errors or [])

    subject_prefix = re.sub(r"[^A-Za-z0-9_-]", "", (subject.subject_code or "SUBJ").upper())[:24] or "SUBJ"

    for row_idx, row in indexed_rows:
        try:
            with db.begin_nested():
                u_name_clean = row.unit_name.strip()
                u_name_key = u_name_clean.lower()
                u_code_explicit = row.unit_code.strip().upper() if row.unit_code else None

                unit_obj: Optional[Unit] = None
                if u_code_explicit and u_code_explicit in units_by_code:
                    unit_obj = units_by_code[u_code_explicit]
                elif not u_code_explicit and u_name_key in units_by_name:
                    unit_obj = units_by_name[u_name_key]

                if unit_obj is not None:
                    if unit_obj.id not in seen_unit_ids:
                        reused_unit_ids.add(unit_obj.id)
                    seen_unit_ids.add(unit_obj.id)
                else:
                    if u_code_explicit:
                        global_conflict = db.query(Unit).filter(Unit.unit_code == u_code_explicit).first()
                        if global_conflict:
                            if global_conflict.subject_id != subject_id:
                                raise ValueError(
                                    f"Unit code '{u_code_explicit}' is already registered under another subject."
                                )
                            if global_conflict.status == "archived":
                                global_conflict.status = "active"
                                global_conflict.unit_name = u_name_clean
                                unit_obj = global_conflict
                            else:
                                unit_obj = global_conflict
                            reused_unit_ids.add(unit_obj.id)
                            seen_unit_ids.add(unit_obj.id)
                    if unit_obj is None:
                        u_num = row.unit_number or next_unit_num
                        next_unit_num = max(next_unit_num, u_num + 1)
                        u_code = u_code_explicit or _unique_auto_unit_code(db, subject_prefix, u_num)
                        unit_obj = Unit(
                            subject_id=subject_id,
                            unit_number=u_num,
                            unit_name=u_name_clean,
                            unit_code=u_code,
                            description=row.unit_description,
                            display_order=next_unit_order,
                            status="active",
                        )
                        next_unit_order += 1
                        db.add(unit_obj)
                        db.flush()
                        units_created += 1
                        seen_unit_ids.add(unit_obj.id)

                    units_by_code[unit_obj.unit_code.upper()] = unit_obj
                    units_by_name[unit_obj.unit_name.strip().lower()] = unit_obj

                # Load chapters for this unit lazily
                if unit_obj.id not in chapters_by_unit:
                    existing_chaps = (
                        db.query(Chapter)
                        .filter(Chapter.unit_id == unit_obj.id, Chapter.status != "archived")
                        .order_by(Chapter.display_order)
                        .all()
                    )
                    chapters_by_unit[unit_obj.id] = {c.chapter_code.upper(): c for c in existing_chaps if c.chapter_code}
                    chapters_by_unit_name[unit_obj.id] = {c.chapter_name.strip().lower(): c for c in existing_chaps}

                if not row.chapter_name and not row.chapter_code:
                    continue

                c_name_clean = (row.chapter_name or row.chapter_code or "").strip()
                c_name_key = c_name_clean.lower()
                c_code_explicit = row.chapter_code.strip().upper() if row.chapter_code else None
                u_chaps_code = chapters_by_unit[unit_obj.id]
                u_chaps_name = chapters_by_unit_name[unit_obj.id]

                chap_obj: Optional[Chapter] = None
                if c_code_explicit and c_code_explicit in u_chaps_code:
                    chap_obj = u_chaps_code[c_code_explicit]
                elif not c_code_explicit and c_name_key in u_chaps_name:
                    chap_obj = u_chaps_name[c_name_key]

                if chap_obj is not None:
                    if chap_obj.id not in seen_chapter_ids:
                        reused_chapter_ids.add(chap_obj.id)
                    seen_chapter_ids.add(chap_obj.id)
                else:
                    existing_ch_nums = [c.chapter_number for c in u_chaps_code.values()]
                    c_num = row.chapter_number or (max(existing_ch_nums, default=0) + 1)
                    c_order = max([c.display_order for c in u_chaps_code.values()], default=-1) + 1
                    c_code = c_code_explicit
                    if not c_code:
                        base_c = f"{unit_obj.unit_code}-CH{c_num}"[:64]
                        c_code = base_c
                        suf = 1
                        while c_code in u_chaps_code:
                            c_code = f"{unit_obj.unit_code}-CH{c_num}-{suf}"[:64]
                            suf += 1

                    # Handle previously archived chapter with same unique (unit_id, chapter_code)
                    archived_chap = (
                        db.query(Chapter)
                        .filter(Chapter.unit_id == unit_obj.id, Chapter.chapter_code == c_code)
                        .first()
                    )
                    if archived_chap:
                        archived_chap.status = "active"
                        archived_chap.chapter_name = c_name_clean
                        archived_chap.description = row.chapter_description or archived_chap.description
                        chap_obj = archived_chap
                        reused_chapter_ids.add(chap_obj.id)
                    else:
                        chap_obj = Chapter(
                            unit_id=unit_obj.id,
                            chapter_number=c_num,
                            chapter_name=c_name_clean,
                            chapter_code=c_code,
                            description=row.chapter_description,
                            display_order=c_order,
                            status="active",
                        )
                        db.add(chap_obj)
                        db.flush()
                        chapters_created += 1

                    seen_chapter_ids.add(chap_obj.id)
                    u_chaps_code[chap_obj.chapter_code.upper()] = chap_obj
                    u_chaps_name[chap_obj.chapter_name.strip().lower()] = chap_obj

                # Load topics for this chapter lazily
                if chap_obj.id not in topics_by_chapter:
                    existing_topics = (
                        db.query(Topic)
                        .filter(Topic.chapter_id == chap_obj.id, Topic.status != "archived")
                        .order_by(Topic.display_order)
                        .all()
                    )
                    topics_by_chapter[chap_obj.id] = {t.topic_name.strip().lower(): t for t in existing_topics}
                    topics_by_chapter_code[chap_obj.id] = {
                        t.topic_code.strip().upper(): t for t in existing_topics if t.topic_code
                    }

                if not row.topic_name:
                    continue

                t_name_clean = row.topic_name.strip()
                t_name_key = t_name_clean.lower()
                t_code_explicit = row.topic_code.strip().upper() if row.topic_code else None
                ch_topics_name = topics_by_chapter[chap_obj.id]
                ch_topics_code = topics_by_chapter_code[chap_obj.id]

                if t_name_key in ch_topics_name or (t_code_explicit and t_code_explicit in ch_topics_code):
                    topics_skipped += 1
                    continue

                t_num = len(ch_topics_name) + 1
                t_code = t_code_explicit or f"{chap_obj.chapter_code}-T{t_num}"[:64]
                if not t_code_explicit:
                    suf = 1
                    while t_code in ch_topics_code:
                        t_code = f"{chap_obj.chapter_code}-T{t_num}-{suf}"[:64]
                        suf += 1

                t_order = max([t.display_order for t in ch_topics_name.values()], default=-1) + 1
                topic_obj = Topic(
                    chapter_id=chap_obj.id,
                    topic_name=t_name_clean,
                    topic_code=t_code,
                    description=row.topic_description,
                    display_order=t_order,
                    status="active",
                )
                db.add(topic_obj)
                db.flush()
                topics_created += 1
                ch_topics_name[t_name_key] = topic_obj
                if topic_obj.topic_code:
                    ch_topics_code[topic_obj.topic_code.upper()] = topic_obj
        except Exception as row_err:
            errors.append(SyllabusBulkImportErrorItem(row=row_idx, message=str(row_err)))

    db.commit()

    log_audit_event(
        db,
        action="syllabus.bulk_import",
        entity_name="subjects",
        entity_id=subject.id,
        actor_id=admin.id,
        actor_email=admin.email,
        details={
            "subject_code": subject.subject_code,
            "units_created": units_created,
            "chapters_created": chapters_created,
            "topics_created": topics_created,
            "errors_count": len(errors),
        },
    )

    return SyllabusBulkImportResponse(
        success=(units_created + chapters_created + topics_created > 0) or len(errors) == 0,
        subject_id=subject.id,
        subject_code=subject.subject_code,
        subject_name=subject.subject_name,
        total_rows_processed=len(indexed_rows) + len(initial_errors or []),
        units_created=units_created,
        units_reused=len(reused_unit_ids),
        chapters_created=chapters_created,
        chapters_reused=len(reused_chapter_ids),
        topics_created=topics_created,
        topics_skipped=topics_skipped,
        errors=errors,
    )
