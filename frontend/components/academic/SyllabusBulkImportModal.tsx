'use client';

import React, { useState, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  Upload,
  FileSpreadsheet,
  FileText,
  Download,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  X,
  Layers,
  ListTree,
  FolderUp,
  FileCheck,
  SlidersHorizontal,
  ArrowLeft,
} from 'lucide-react';
import {
  academicService,
  Subject,
  SyllabusBulkImportRow,
  SyllabusBulkImportResult,
  SyllabusBulkPreviewResult,
  SyllabusBulkPreviewRow,
} from '@/services/academicService';

interface SyllabusBulkImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  subject: Subject;
  token: string;
  onImported: () => Promise<void> | void;
}

const OUTLINE_SAMPLE = `Unit 1: Foundations & Problem Solving
  Chapter 1: Intelligent Agents
    Topic: PEAS Representation
    Topic: Rationality & Autonomy
  Chapter 2: Search Strategies
    Topic: BFS & DFS Traversal
    Topic: A* Heuristic Search
Unit 2: Knowledge & Reasoning
  Chapter 1: Propositional Logic
    Topic: Truth Tables & Inference`;

function parseQuickOutlineText(raw: string): SyllabusBulkImportRow[] {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.replace(/\t/g, '  '))
    .filter((l) => l.trim().length > 0);

  if (lines.length === 0) return [];

  if (lines.some((l) => l.includes('|'))) {
    const rows: SyllabusBulkImportRow[] = [];
    for (const line of lines) {
      const parts = line.split('|').map((p) => p.trim());
      if (!parts[0]) continue;
      if (parts[0].toLowerCase() === 'unit' || parts[0].toLowerCase() === 'unit_name') continue;
      rows.push({
        unit_name: parts[0],
        chapter_name: parts[1] || undefined,
        topic_name: parts[2] || undefined,
        topic_description: parts[3] || undefined,
        chapter_description: parts[4] || undefined,
        unit_description: parts[5] || undefined,
      });
    }
    return rows;
  }

  const splitNameAndDesc = (segment: string): { name: string; description?: string } => {
    const idx = segment.indexOf('::');
    if (idx === -1) return { name: segment.trim() };
    const name = segment.slice(0, idx).trim();
    const desc = segment.slice(idx + 2).trim();
    return { name, description: desc || undefined };
  };

  const rows: SyllabusBulkImportRow[] = [];
  let currentUnit: { unit_number?: number; unit_name: string; unit_description?: string } | null = null;
  let currentChapter: { chapter_number?: number; chapter_name: string; chapter_description?: string } | null = null;
  let currentUnitHasChildren = false;
  let currentChapterHasTopics = false;
  let unitCounter = 0;
  let chapterCounter = 0;

  const flushUnitIfLeaf = () => {
    if (currentUnit && !currentUnitHasChildren) {
      rows.push({
        unit_number: currentUnit.unit_number,
        unit_name: currentUnit.unit_name,
        unit_description: currentUnit.unit_description,
      });
    }
  };

  const flushChapterIfLeaf = () => {
    if (currentUnit && currentChapter && !currentChapterHasTopics) {
      rows.push({
        unit_number: currentUnit.unit_number,
        unit_name: currentUnit.unit_name,
        unit_description: currentUnit.unit_description,
        chapter_number: currentChapter.chapter_number,
        chapter_name: currentChapter.chapter_name,
        chapter_description: currentChapter.chapter_description,
      });
    }
  };

  for (const rawLine of lines) {
    const indent = rawLine.length - rawLine.trimStart().length;
    const trimmed = rawLine.trim().replace(/^[-*•]\s+/, '');

    const unitMatch = trimmed.match(/^unit\s*(\d+)?\s*[:.\-–]?\s+(.+)$/i);
    const chapMatch = trimmed.match(/^(?:chapter|ch)\s*(\d+)?\s*[:.\-–]?\s+(.+)$/i);
    const topicMatch = trimmed.match(/^topic\s*\d*\s*[:.\-–]?\s+(.+)$/i);

    if (unitMatch || (indent === 0 && !chapMatch && !topicMatch)) {
      flushChapterIfLeaf();
      flushUnitIfLeaf();
      unitCounter += 1;
      chapterCounter = 0;
      const parsedNum = unitMatch?.[1] ? parseInt(unitMatch[1], 10) : unitCounter;
      const { name, description } = splitNameAndDesc(unitMatch?.[2] || trimmed);
      if (name.length >= 1) {
        currentUnit = { unit_number: parsedNum, unit_name: name, unit_description: description };
        currentChapter = null;
        currentUnitHasChildren = false;
        currentChapterHasTopics = false;
      }
      continue;
    }

    if (!currentUnit) continue;

    if (chapMatch || (indent > 0 && indent <= 3 && !topicMatch)) {
      flushChapterIfLeaf();
      chapterCounter += 1;
      const parsedChNum = chapMatch?.[1] ? parseInt(chapMatch[1], 10) : chapterCounter;
      const { name: cName, description: cDesc } = splitNameAndDesc(chapMatch?.[2] || trimmed);
      if (cName.length >= 1) {
        currentChapter = { chapter_number: parsedChNum, chapter_name: cName, chapter_description: cDesc };
        currentUnitHasChildren = true;
        currentChapterHasTopics = false;
      }
      continue;
    }

    const { name: tName, description: tDesc } = splitNameAndDesc(topicMatch?.[1] || trimmed);
    if (tName.length >= 1) {
      if (!currentChapter) {
        chapterCounter += 1;
        currentChapter = { chapter_number: chapterCounter, chapter_name: 'General' };
        currentUnitHasChildren = true;
      }
      rows.push({
        unit_number: currentUnit.unit_number,
        unit_name: currentUnit.unit_name,
        unit_description: currentUnit.unit_description,
        chapter_number: currentChapter.chapter_number,
        chapter_name: currentChapter.chapter_name,
        chapter_description: currentChapter.chapter_description,
        topic_name: tName,
        topic_description: tDesc,
      });
      currentChapterHasTopics = true;
      currentUnitHasChildren = true;
    }
  }

  flushChapterIfLeaf();
  flushUnitIfLeaf();
  return rows;
}

function escapeCsvCell(val: unknown): string {
  const s = String(val ?? '');
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function SyllabusBulkImportModal({
  isOpen,
  onClose,
  subject,
  token,
  onImported,
}: SyllabusBulkImportModalProps) {
  const [stage, setStage] = useState<'upload' | 'preview' | 'result'>('upload');
  const [mode, setMode] = useState<'file' | 'outline'>('file');
  const [dragActive, setDragActive] = useState<boolean>(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [outlineText, setOutlineText] = useState<string>(OUTLINE_SAMPLE);

  const [validating, setValidating] = useState<boolean>(false);
  const [importing, setImporting] = useState<boolean>(false);
  const [downloadingFormat, setDownloadingFormat] = useState<'csv' | 'xlsx' | null>(null);

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [preview, setPreview] = useState<SyllabusBulkPreviewResult | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [policy, setPolicy] = useState<'import_valid' | 'all_or_nothing'>('import_valid');
  const [duplicateStrategy, setDuplicateStrategy] = useState<'skip' | 'fail'>('skip');
  const [importDescriptions, setImportDescriptions] = useState<boolean>(true);
  const [selectedIssueRow, setSelectedIssueRow] = useState<SyllabusBulkPreviewRow | null>(null);
  const [result, setResult] = useState<SyllabusBulkImportResult | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const outlineRows = useMemo(() => parseQuickOutlineText(outlineText), [outlineText]);

  const outlineStats = useMemo(() => {
    const units = new Set<string>();
    const chapters = new Set<string>();
    let topics = 0;
    for (const r of outlineRows) {
      units.add(r.unit_name.trim().toLowerCase());
      if (r.chapter_name) {
        chapters.add(`${r.unit_name.trim().toLowerCase()}::${r.chapter_name.trim().toLowerCase()}`);
      }
      if (r.topic_name) topics += 1;
    }
    return { units: units.size, chapters: chapters.size, topics };
  }, [outlineRows]);

  const filteredPreviewRows = useMemo(() => {
    if (!preview) return [];
    if (statusFilter === 'all') return preview.rows;
    return preview.rows.filter((r) => r.validation_status === statusFilter);
  }, [preview, statusFilter]);

  if (!isOpen || typeof document === 'undefined') return null;

  const validateAndSelectFile = (file: File) => {
    const ext = file.name.split('.').pop()?.toLowerCase();
    if (ext !== 'csv' && ext !== 'xlsx') {
      setErrorMsg('Invalid file format. Only .xlsx and .csv files are supported.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setErrorMsg('File size exceeds 5 MB limit.');
      return;
    }
    setSelectedFile(file);
    setErrorMsg(null);
  };

  const handleDownloadTemplate = async (fmt: 'csv' | 'xlsx') => {
    setDownloadingFormat(fmt);
    setErrorMsg(null);
    try {
      await academicService.downloadSyllabusTemplate(token, fmt, subject.id);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to download template.');
    } finally {
      setDownloadingFormat(null);
    }
  };

  const handleValidatePreview = async () => {
    setErrorMsg(null);
    if (mode === 'file' && !selectedFile) {
      setErrorMsg('Please select a .csv or .xlsx syllabus file first.');
      return;
    }
    if (mode === 'outline' && outlineRows.length === 0) {
      setErrorMsg('No valid Unit / Chapter / Topic rows detected in pasted text.');
      return;
    }

    setValidating(true);
    try {
      const res =
        mode === 'file' && selectedFile
          ? await academicService.previewSyllabusFile(token, subject.id, selectedFile, importDescriptions)
          : await academicService.previewSyllabusRows(token, subject.id, outlineRows, importDescriptions);
      setPreview(res);
      setStatusFilter('all');
      setStage('preview');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to validate syllabus data.');
    } finally {
      setValidating(false);
    }
  };

  const handleConfirmImport = async () => {
    if (!preview) return;
    if (policy === 'all_or_nothing' && preview.invalid_rows > 0) {
      setErrorMsg(
        `Cannot execute under 'All-or-Nothing' policy while ${preview.invalid_rows} invalid row(s) exist.`
      );
      return;
    }
    if (policy === 'all_or_nothing' && duplicateStrategy === 'fail' && preview.duplicate_rows > 0) {
      setErrorMsg(
        `Cannot execute under 'All-or-Nothing' with 'Reject Duplicates' while ${preview.duplicate_rows} duplicate row(s) exist.`
      );
      return;
    }

    setImporting(true);
    setErrorMsg(null);
    try {
      const res =
        mode === 'file' && selectedFile
          ? await academicService.bulkImportSyllabusFile(
              token,
              subject.id,
              selectedFile,
              policy,
              duplicateStrategy,
              importDescriptions
            )
          : await academicService.bulkImportSyllabusRows(
              token,
              subject.id,
              outlineRows,
              policy,
              duplicateStrategy,
              importDescriptions
            );
      setResult(res);
      setStage('result');
      if (res.units_created + res.chapters_created + res.topics_created > 0) {
        await onImported();
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Syllabus bulk import failed.');
    } finally {
      setImporting(false);
    }
  };

  const handleDownloadIssueReportCsv = () => {
    if (!preview && !result) return;
    const csvRows: string[] = [
      'Row #,Status,Unit Code,Unit Name,Chapter Code,Chapter Name,Topic Code,Topic Name,Details',
    ];

    if (result && result.errors.length + result.skipped_duplicates.length > 0 && !preview) {
      for (const err of result.errors) {
        csvRows.push(
          [err.row, 'invalid', '', '', '', '', '', '', err.message].map(escapeCsvCell).join(',')
        );
      }
      for (const dup of result.skipped_duplicates) {
        csvRows.push(
          [dup.row, 'duplicate', '', '', '', '', dup.code || '', dup.name, dup.reason]
            .map(escapeCsvCell)
            .join(',')
        );
      }
    } else if (preview) {
      for (const r of preview.rows) {
        if (r.validation_status === 'valid') continue;
        const details = [...(r.errors || []), ...(r.warnings || [])].join(' | ');
        csvRows.push(
          [
            r.row_number,
            r.validation_status,
            r.unit_code || '',
            r.unit_name || '',
            r.chapter_code || '',
            r.chapter_name || '',
            r.topic_code || '',
            r.topic_name || '',
            details,
          ]
            .map(escapeCsvCell)
            .join(',')
        );
      }
    }

    const blob = new Blob([csvRows.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${subject.subject_code.toLowerCase()}_syllabus_import_issues.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.URL.revokeObjectURL(url);
  };

  const statusBadge = (st: string) => {
    switch (st) {
      case 'valid':
        return (
          <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
            Valid
          </span>
        );
      case 'invalid':
        return (
          <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-rose-500/20 text-rose-400 border border-rose-500/30">
            Invalid
          </span>
        );
      case 'duplicate':
        return (
          <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-500/20 text-amber-400 border border-amber-500/30">
            Duplicate
          </span>
        );
      case 'warning':
        return (
          <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-yellow-500/20 text-yellow-400 border border-yellow-500/30">
            Warning
          </span>
        );
      default:
        return (
          <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-700 text-slate-300">
            {st}
          </span>
        );
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm">
      <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-5xl max-h-[92vh] overflow-y-auto p-5 sm:p-6 space-y-5 shadow-2xl">
        {/* Modal Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3">
          <div>
            <h3 className="font-semibold text-white text-base sm:text-lg flex items-center gap-2">
              <Upload className="w-5 h-5 text-emerald-400" />
              <span>Syllabus Bulk Import &amp; Validation</span>
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Target Master Subject:{' '}
              <span className="text-cyan-400 font-semibold">
                {subject.subject_code} - {subject.subject_name}
              </span>{' '}
              &bull; {stage === 'upload' ? 'Step 1: Upload or Paste' : stage === 'preview' ? 'Step 2: Inspect Validation & Policy' : 'Step 3: Import Summary'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Error Alert */}
        {errorMsg && (
          <div className="p-3.5 rounded-xl bg-rose-950/60 border border-rose-500/40 text-xs text-rose-200 flex items-start justify-between gap-2">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
            <button onClick={() => setErrorMsg(null)} className="text-rose-400 hover:text-white">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* STAGE 1: UPLOAD OR OUTLINE */}
        {stage === 'upload' && (
          <div className="space-y-5">
            {/* Template Download Banner (same style as Question Import) */}
            <div className="bg-gradient-to-r from-blue-900/40 via-indigo-900/30 to-purple-900/40 border border-blue-500/30 rounded-xl p-4 sm:p-5 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
              <div>
                <h4 className="text-white font-semibold text-sm sm:text-base flex items-center gap-2">
                  <span className="p-1.5 bg-blue-500/20 text-blue-400 rounded-lg">
                    <FileCheck className="w-4 h-4 text-blue-400" />
                  </span>
                  <span>Official Syllabus Import Templates</span>
                </h4>
                <p className="text-slate-300 text-xs mt-1">
                  Columns: <span className="font-mono text-cyan-300">unit_number, unit_code, unit_name, chapter_number, chapter_code, chapter_name, topic_code, topic_name</span> plus optional <span className="font-mono text-emerald-300">unit_description, chapter_description, topic_description</span>. Strict validation checks bad numbers, 1-char names, code/name mismatches, and duplicates.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                <button
                  type="button"
                  onClick={() => handleDownloadTemplate('xlsx')}
                  disabled={downloadingFormat !== null}
                  className="px-3.5 py-2 bg-emerald-600/80 hover:bg-emerald-500 text-white rounded-lg text-xs font-medium transition flex items-center gap-1.5 border border-emerald-400/30 disabled:opacity-50"
                >
                  {downloadingFormat === 'xlsx' ? (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-200" />
                  )}
                  <span>Download Excel (.xlsx)</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleDownloadTemplate('csv')}
                  disabled={downloadingFormat !== null}
                  className="px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg text-xs font-medium transition flex items-center gap-1.5 border border-slate-700 disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5 text-cyan-400" />
                  <span>{downloadingFormat === 'csv' ? 'Downloading...' : 'Download CSV'}</span>
                </button>
              </div>
            </div>

            {/* Mode Switch */}
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setMode('file');
                  setErrorMsg(null);
                }}
                className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 border transition-colors ${
                  mode === 'file'
                    ? 'bg-brand-600/25 border-brand-500/50 text-white'
                    : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                <FileSpreadsheet className="w-4 h-4 text-emerald-400" />
                <span>Upload Excel / CSV File</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setMode('outline');
                  setErrorMsg(null);
                }}
                className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 border transition-colors ${
                  mode === 'outline'
                    ? 'bg-brand-600/25 border-brand-500/50 text-white'
                    : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                <ListTree className="w-4 h-4 text-cyan-400" />
                <span>Quick Outline / Paste Text</span>
              </button>
            </div>

            {mode === 'file' ? (
              <div
                onDragEnter={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setDragActive(true);
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setDragActive(true);
                }}
                onDragLeave={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setDragActive(false);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setDragActive(false);
                  if (e.dataTransfer.files?.[0]) {
                    validateAndSelectFile(e.dataTransfer.files[0]);
                  }
                }}
                onClick={() => fileInputRef.current?.click()}
                className={`p-8 sm:p-10 rounded-2xl border-2 border-dashed text-center cursor-pointer transition-all space-y-2 ${
                  dragActive
                    ? 'border-brand-500 bg-brand-950/20'
                    : 'border-slate-700 hover:border-brand-500/60 bg-slate-950/60'
                }`}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".csv,.xlsx"
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.[0]) {
                      validateAndSelectFile(e.target.files[0]);
                    }
                  }}
                />
                <FolderUp className="w-10 h-10 text-emerald-400 mx-auto" />
                {selectedFile ? (
                  <div className="space-y-1">
                    <p className="text-sm font-semibold text-white">{selectedFile.name}</p>
                    <p className="text-xs text-slate-400">
                      {(selectedFile.size / 1024).toFixed(1)} KB &bull; Ready to validate (click to replace)
                    </p>
                  </div>
                ) : (
                  <div className="space-y-1">
                    <p className="text-sm font-semibold text-slate-200">
                      Drag &amp; drop or click to select <span className="text-emerald-400">.xlsx</span> /{' '}
                      <span className="text-cyan-400">.csv</span>
                    </p>
                    <p className="text-xs text-slate-400">
                      Up to 5 MB &bull; Pre-validates before saving to database
                    </p>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                <p className="text-[11px] text-slate-400">
                  Optional descriptions: append <code className="text-emerald-300">:: Description text</code> to any Unit/Chapter/Topic line, or use <code className="text-cyan-300">Unit | Chapter | Topic | Topic Description</code>.
                </p>
                <textarea
                  rows={9}
                  value={outlineText}
                  onChange={(e) => setOutlineText(e.target.value)}
                  placeholder="Paste Units, Chapters & Topics outline or `Unit | Chapter | Topic | Optional Description` rows..."
                  className="w-full rounded-xl bg-slate-950 border border-slate-800 p-3.5 text-xs font-mono text-slate-100 focus:outline-none focus:border-brand-500"
                />
                <div className="flex items-center justify-between flex-wrap gap-2 p-3 rounded-xl bg-slate-950/70 border border-slate-800 text-xs">
                  <span className="text-slate-300 flex items-center gap-1.5">
                    <Layers className="w-4 h-4 text-amber-400" />
                    Parsed Outline Detection:
                  </span>
                  <div className="flex items-center gap-3 font-mono">
                    <span className="text-amber-300">{outlineStats.units} Units</span>
                    <span className="text-cyan-300">{outlineStats.chapters} Chapters</span>
                    <span className="text-emerald-300">{outlineStats.topics} Topics</span>
                  </div>
                </div>
              </div>
            )}

            {/* Optional Description Import Toggle */}
            <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-950/70 border border-slate-800 cursor-pointer text-xs">
              <input
                type="checkbox"
                checked={importDescriptions}
                onChange={(e) => setImportDescriptions(e.target.checked)}
                className="mt-0.5 w-4 h-4 rounded text-emerald-500"
              />
              <div>
                <span className="font-semibold text-white block">Import Descriptions (Optional)</span>
                <span className="text-[11px] text-slate-400">
                  Save <code className="text-slate-300">unit_description</code>, <code className="text-slate-300">chapter_description</code>, and <code className="text-slate-300">topic_description</code> when provided; uncheck to skip importing descriptions.
                </span>
              </div>
            </label>

            <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-800">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={validating || (mode === 'file' ? !selectedFile : outlineRows.length === 0)}
                onClick={handleValidatePreview}
                className="px-5 py-2 rounded-xl bg-gradient-to-r from-brand-600 to-indigo-600 hover:from-brand-500 hover:to-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed text-xs font-semibold text-white flex items-center gap-2 shadow-lg"
              >
                {validating ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    <span>Validating Syllabus...</span>
                  </>
                ) : (
                  <>
                    <FileCheck className="w-3.5 h-3.5" />
                    <span>Validate &amp; Preview</span>
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        {/* STAGE 2: VALIDATION PREVIEW & POLICY EXECUTION (same model as Question Import) */}
        {stage === 'preview' && preview && (
          <div className="space-y-5">
            {/* 5 Metric Cards */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
              <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3.5">
                <p className="text-[11px] text-slate-400 uppercase font-semibold">Total Rows</p>
                <p className="text-2xl font-bold text-white mt-0.5">{preview.total_rows}</p>
              </div>
              <div className="bg-emerald-950/20 border border-emerald-500/30 rounded-xl p-3.5">
                <p className="text-[11px] text-emerald-400 uppercase font-semibold">Valid Rows</p>
                <p className="text-2xl font-bold text-emerald-400 mt-0.5">{preview.valid_rows}</p>
              </div>
              <div className="bg-rose-950/20 border border-rose-500/30 rounded-xl p-3.5">
                <p className="text-[11px] text-rose-400 uppercase font-semibold">Invalid Rows</p>
                <p className="text-2xl font-bold text-rose-400 mt-0.5">{preview.invalid_rows}</p>
              </div>
              <div className="bg-amber-950/20 border border-amber-500/30 rounded-xl p-3.5">
                <p className="text-[11px] text-amber-400 uppercase font-semibold">Duplicates</p>
                <p className="text-2xl font-bold text-amber-400 mt-0.5">{preview.duplicate_rows}</p>
              </div>
              <div className="bg-yellow-950/20 border border-yellow-500/30 rounded-xl p-3.5">
                <p className="text-[11px] text-yellow-400 uppercase font-semibold">Warnings</p>
                <p className="text-2xl font-bold text-yellow-400 mt-0.5">{preview.warning_rows}</p>
              </div>
            </div>

            {/* Hierarchy Impact Summary */}
            <div className="bg-slate-950/60 border border-slate-800 rounded-xl p-3.5 flex flex-wrap items-center gap-2 text-xs">
              <span className="text-slate-400 font-semibold uppercase text-[11px] mr-1">Impact Plan:</span>
              <span className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-700 text-amber-300 font-mono">
                Units: +{preview.units_to_create} new ({preview.units_reused} reused)
              </span>
              <span className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-700 text-cyan-300 font-mono">
                Chapters: +{preview.chapters_to_create} new ({preview.chapters_reused} reused)
              </span>
              <span className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-700 text-emerald-300 font-mono">
                Topics: +{preview.topics_to_create} new
              </span>
            </div>

            {/* Filter Tabs & CSV Error Export */}
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
              <div className="flex flex-wrap gap-1.5 p-1 bg-slate-950 border border-slate-800 rounded-xl text-xs">
                {[
                  { id: 'all', label: `All (${preview.total_rows})` },
                  { id: 'valid', label: `Valid (${preview.valid_rows})` },
                  { id: 'invalid', label: `Invalid (${preview.invalid_rows})` },
                  { id: 'duplicate', label: `Duplicates (${preview.duplicate_rows})` },
                  { id: 'warning', label: `Warnings (${preview.warning_rows})` },
                ].map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setStatusFilter(tab.id)}
                    className={`px-3 py-1.5 rounded-lg transition font-medium ${
                      statusFilter === tab.id
                        ? 'bg-indigo-600 text-white'
                        : 'text-slate-400 hover:text-white hover:bg-slate-800'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {(preview.invalid_rows > 0 || preview.duplicate_rows > 0) && (
                <button
                  type="button"
                  onClick={handleDownloadIssueReportCsv}
                  className="px-3.5 py-1.5 bg-rose-600/80 hover:bg-rose-500 text-white text-xs font-medium rounded-lg transition border border-rose-400/30 flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download Row Issues (.csv)</span>
                </button>
              )}
            </div>

            {/* Row-by-Row Validation Table (Desktop) */}
            <div className="hidden md:block bg-slate-950 border border-slate-800 rounded-xl overflow-hidden">
              <div className="overflow-x-auto max-h-[300px]">
                <table className="w-full text-left text-xs text-slate-300">
                  <thead className="bg-slate-900 text-slate-400 uppercase sticky top-0 border-b border-slate-800 z-10">
                    <tr>
                      <th className="py-2.5 px-3">Row #</th>
                      <th className="py-2.5 px-3">Status</th>
                      <th className="py-2.5 px-3">Unit</th>
                      <th className="py-2.5 px-3">Chapter</th>
                      <th className="py-2.5 px-3">Topic</th>
                      <th className="py-2.5 px-3 text-right">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {filteredPreviewRows.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="text-center py-8 text-slate-400">
                          No rows match the selected filter.
                        </td>
                      </tr>
                    ) : (
                      filteredPreviewRows.map((row) => (
                        <tr key={`${row.row_number}-${row.validation_status}`} className="hover:bg-slate-900/60">
                          <td className="py-2.5 px-3 font-mono text-slate-400">{row.row_number}</td>
                          <td className="py-2.5 px-3">{statusBadge(row.validation_status)}</td>
                          <td className="py-2.5 px-3">
                            <span className="font-medium text-white">{row.unit_name || '—'}</span>
                            {row.unit_code && (
                              <span className="block font-mono text-[10px] text-amber-300">{row.unit_code}</span>
                            )}
                            {importDescriptions && row.unit_description && (
                              <span className="block text-[10px] text-slate-400 truncate max-w-[170px]" title={row.unit_description}>
                                {row.unit_description}
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3">
                            <span className="text-slate-200">{row.chapter_name || '—'}</span>
                            {row.chapter_code && (
                              <span className="block font-mono text-[10px] text-cyan-300">{row.chapter_code}</span>
                            )}
                            {importDescriptions && row.chapter_description && (
                              <span className="block text-[10px] text-slate-400 truncate max-w-[170px]" title={row.chapter_description}>
                                {row.chapter_description}
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3">
                            <span className="text-slate-200">{row.topic_name || '—'}</span>
                            {row.topic_code && (
                              <span className="block font-mono text-[10px] text-emerald-300">{row.topic_code}</span>
                            )}
                            {importDescriptions && row.topic_description && (
                              <span className="block text-[10px] text-slate-400 truncate max-w-[170px]" title={row.topic_description}>
                                {row.topic_description}
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            {row.errors.length > 0 || row.warnings.length > 0 ? (
                              <button
                                type="button"
                                onClick={() => setSelectedIssueRow(row)}
                                className={`px-2 py-1 rounded border text-[11px] font-medium ${
                                  row.errors.length > 0
                                    ? 'bg-rose-950/50 border-rose-500/30 text-rose-300 hover:bg-rose-900/50'
                                    : row.is_duplicate
                                    ? 'bg-amber-950/50 border-amber-500/30 text-amber-300 hover:bg-amber-900/50'
                                    : 'bg-yellow-950/40 border-yellow-500/30 text-yellow-300'
                                }`}
                              >
                                {row.errors.length > 0
                                  ? `View Errors (${row.errors.length})`
                                  : row.is_duplicate
                                  ? 'Duplicate Info'
                                  : `Warning (${row.warnings.length})`}
                              </button>
                            ) : (
                              <span className="text-emerald-400">OK</span>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Mobile Cards */}
            <div className="md:hidden space-y-2.5 max-h-[260px] overflow-y-auto">
              {filteredPreviewRows.map((row) => (
                <div
                  key={`${row.row_number}-${row.validation_status}`}
                  className="p-3 rounded-xl bg-slate-950 border border-slate-800 space-y-1.5 text-xs"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-slate-400">Row #{row.row_number}</span>
                    {statusBadge(row.validation_status)}
                  </div>
                  <div className="text-white font-medium">
                    {row.unit_name || '—'} {row.chapter_name ? `> ${row.chapter_name}` : ''}{' '}
                    {row.topic_name ? `> ${row.topic_name}` : ''}
                  </div>
                  {(row.errors.length > 0 || row.warnings.length > 0) && (
                    <div className="text-[11px] text-rose-300">
                      {[...row.errors, ...row.warnings].join(' | ')}
                    </div>
                  )}
                </div>
              ))}
            </div>

            {/* Policy & Duplicate Strategy (same pattern as Question Import) */}
            <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-4 space-y-4">
              <h4 className="text-white font-semibold text-xs sm:text-sm flex items-center gap-2">
                <SlidersHorizontal className="w-4 h-4 text-brand-400" />
                <span>Import Policy &amp; Duplicate Handling</span>
              </h4>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                <div className="space-y-1.5">
                  <label className="text-[11px] uppercase font-semibold text-slate-400 block">
                    Validation Mode
                  </label>
                  <label className="flex items-start gap-2.5 p-2.5 rounded-lg bg-slate-900 border border-slate-700 cursor-pointer">
                    <input
                      type="radio"
                      name="syllabus_policy"
                      checked={policy === 'import_valid'}
                      onChange={() => setPolicy('import_valid')}
                      className="mt-0.5"
                    />
                    <div>
                      <span className="font-semibold text-white block">Import Valid Only</span>
                      <span className="text-[11px] text-slate-400">
                        Commit all valid entries and skip invalid rows in the report.
                      </span>
                    </div>
                  </label>
                  <label className="flex items-start gap-2.5 p-2.5 rounded-lg bg-slate-900 border border-slate-700 cursor-pointer">
                    <input
                      type="radio"
                      name="syllabus_policy"
                      checked={policy === 'all_or_nothing'}
                      onChange={() => setPolicy('all_or_nothing')}
                      className="mt-0.5"
                    />
                    <div>
                      <span className="font-semibold text-white block">Strict (All-or-Nothing)</span>
                      <span className="text-[11px] text-slate-400">
                        Abort the entire batch if any invalid row is present.
                      </span>
                    </div>
                  </label>
                </div>

                <div className="space-y-1.5">
                  <label className="text-[11px] uppercase font-semibold text-slate-400 block">
                    Duplicate Strategy
                  </label>
                  <label className="flex items-start gap-2.5 p-2.5 rounded-lg bg-slate-900 border border-slate-700 cursor-pointer">
                    <input
                      type="radio"
                      name="syllabus_dup"
                      checked={duplicateStrategy === 'skip'}
                      onChange={() => setDuplicateStrategy('skip')}
                      className="mt-0.5"
                    />
                    <div>
                      <span className="font-semibold text-white block">Skip Duplicates &amp; List Rows</span>
                      <span className="text-[11px] text-slate-400">
                        Reuse existing units/chapters, skip duplicate topics, and record each skipped row.
                      </span>
                    </div>
                  </label>
                  <label className="flex items-start gap-2.5 p-2.5 rounded-lg bg-slate-900 border border-slate-700 cursor-pointer">
                    <input
                      type="radio"
                      name="syllabus_dup"
                      checked={duplicateStrategy === 'fail'}
                      onChange={() => setDuplicateStrategy('fail')}
                      className="mt-0.5"
                    />
                    <div>
                      <span className="font-semibold text-white block">Reject Duplicates as Errors</span>
                      <span className="text-[11px] text-slate-400">
                        Treat duplicate topic/unit/chapter rows as validation errors.
                      </span>
                    </div>
                  </label>
                </div>
              </div>

              <label className="flex items-start gap-2.5 p-2.5 rounded-lg bg-slate-900 border border-slate-700 cursor-pointer text-xs">
                <input
                  type="checkbox"
                  checked={importDescriptions}
                  onChange={(e) => setImportDescriptions(e.target.checked)}
                  className="mt-0.5 w-4 h-4 rounded text-emerald-500"
                />
                <div>
                  <span className="font-semibold text-white block">Include Optional Descriptions</span>
                  <span className="text-[11px] text-slate-400">
                    When checked, imports Unit, Chapter, and Topic descriptions if supplied; uncheck to omit descriptions.
                  </span>
                </div>
              </label>
            </div>

            {/* Preview Footer */}
            <div className="flex items-center justify-between gap-2.5 pt-2 border-t border-slate-800">
              <button
                type="button"
                onClick={() => {
                  setStage('upload');
                  setErrorMsg(null);
                }}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200 flex items-center gap-1.5"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back</span>
              </button>

              <button
                type="button"
                disabled={importing}
                onClick={handleConfirmImport}
                className="px-5 py-2 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 disabled:opacity-50 text-xs font-semibold text-white flex items-center gap-2 shadow-lg shadow-emerald-500/20"
              >
                {importing ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    <span>Committing Import...</span>
                  </>
                ) : (
                  <>
                    <Upload className="w-3.5 h-3.5" />
                    <span>Confirm &amp; Execute Import</span>
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        {/* STAGE 3: FINAL IMPORT SUMMARY WITH DETAILED SKIPPED DUPLICATES & ERRORS */}
        {stage === 'result' && result && (
          <div className="space-y-4">
            <div
              className={`p-4 rounded-xl border space-y-3 text-xs ${
                result.errors.length === 0
                  ? 'bg-emerald-950/30 border-emerald-500/40 text-emerald-200'
                  : 'bg-amber-950/30 border-amber-500/40 text-amber-200'
              }`}
            >
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div className="flex items-center gap-2 font-semibold text-sm">
                  <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
                  <span>
                    {result.success
                      ? `Import Completed for ${result.subject_code} (${result.total_rows_processed} rows processed)`
                      : `Import Stopped (${result.errors.length} error(s) found)`}
                  </span>
                </div>

                {(result.errors.length > 0 || result.skipped_duplicates.length > 0) && (
                  <button
                    type="button"
                    onClick={handleDownloadIssueReportCsv}
                    className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs text-slate-200 flex items-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5 text-cyan-400" />
                    <span>Export Summary Issues (.csv)</span>
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 font-mono">
                <div className="p-3 rounded-lg bg-slate-950/80 border border-slate-800">
                  <span className="text-slate-400 block">Units</span>
                  <span className="text-amber-300 font-bold text-sm">+{result.units_created} created</span>{' '}
                  <span className="text-slate-400">({result.units_reused} reused)</span>
                </div>
                <div className="p-3 rounded-lg bg-slate-950/80 border border-slate-800">
                  <span className="text-slate-400 block">Chapters</span>
                  <span className="text-cyan-300 font-bold text-sm">+{result.chapters_created} created</span>{' '}
                  <span className="text-slate-400">({result.chapters_reused} reused)</span>
                </div>
                <div className="p-3 rounded-lg bg-slate-950/80 border border-slate-800">
                  <span className="text-slate-400 block">Topics</span>
                  <span className="text-emerald-300 font-bold text-sm">+{result.topics_created} created</span>{' '}
                  <span className="text-amber-300">({result.topics_skipped} skipped duplicates)</span>
                </div>
              </div>
            </div>

            {/* Detailed Skipped Duplicate Rows List */}
            {result.skipped_duplicates && result.skipped_duplicates.length > 0 && (
              <div className="rounded-xl bg-amber-950/20 border border-amber-500/30 p-3.5 space-y-2">
                <h4 className="text-xs font-semibold text-amber-300 uppercase tracking-wider">
                  Skipped Duplicate Rows ({result.skipped_duplicates.length})
                </h4>
                <div className="max-h-40 overflow-y-auto space-y-1.5 text-xs">
                  {result.skipped_duplicates.map((dup, i) => (
                    <div
                      key={i}
                      className="p-2 rounded-lg bg-slate-950/70 border border-amber-500/20 flex flex-wrap items-center justify-between gap-2"
                    >
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-amber-400 font-bold">Row {dup.row}</span>
                        <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 uppercase text-[10px] font-mono">
                          {dup.entity_type}
                        </span>
                        <span className="text-white font-medium">{dup.name}</span>
                        {dup.code && <span className="font-mono text-[11px] text-slate-400">({dup.code})</span>}
                      </div>
                      <span className="text-[11px] text-amber-200/80">{dup.reason}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Errors List */}
            {result.errors && result.errors.length > 0 && (
              <div className="rounded-xl bg-rose-950/25 border border-rose-500/30 p-3.5 space-y-2">
                <h4 className="text-xs font-semibold text-rose-300 uppercase tracking-wider">
                  Validation &amp; Conflict Errors ({result.errors.length})
                </h4>
                <div className="max-h-40 overflow-y-auto space-y-1 text-xs text-rose-200">
                  {result.errors.map((e, i) => (
                    <div key={i} className="p-2 rounded-lg bg-slate-950/70 border border-rose-500/20">
                      {e.row > 0 ? <strong className="font-mono text-rose-400">Row {e.row}: </strong> : null}
                      {e.message}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex items-center justify-between pt-2 border-t border-slate-800">
              <button
                type="button"
                onClick={() => {
                  setStage('upload');
                  setPreview(null);
                  setResult(null);
                  setErrorMsg(null);
                }}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200"
              >
                Import Another Batch
              </button>
              <button
                type="button"
                onClick={onClose}
                className="px-5 py-2 rounded-xl bg-brand-600 hover:bg-brand-500 text-xs font-semibold text-white"
              >
                Done
              </button>
            </div>
          </div>
        )}

        {/* Row Issue Detail Modal */}
        {selectedIssueRow && (
          <div className="fixed inset-0 z-[110] flex items-center justify-center p-4 bg-black/70">
            <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-md w-full p-5 space-y-3 shadow-2xl">
              <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                <h4 className="text-sm font-semibold text-white">
                  Row #{selectedIssueRow.row_number} Issues
                </h4>
                <button onClick={() => setSelectedIssueRow(null)} className="text-slate-400 hover:text-white">
                  <X className="w-4 h-4" />
                </button>
              </div>
              {selectedIssueRow.errors.length > 0 && (
                <div className="space-y-1">
                  <p className="text-[11px] font-semibold uppercase text-rose-400">Errors</p>
                  {selectedIssueRow.errors.map((err, idx) => (
                    <div key={idx} className="p-2 rounded bg-rose-950/40 border border-rose-500/30 text-xs text-rose-200">
                      {err}
                    </div>
                  ))}
                </div>
              )}
              {selectedIssueRow.warnings.length > 0 && (
                <div className="space-y-1">
                  <p className="text-[11px] font-semibold uppercase text-amber-400">Warnings / Duplicates</p>
                  {selectedIssueRow.warnings.map((w, idx) => (
                    <div key={idx} className="p-2 rounded bg-amber-950/30 border border-amber-500/30 text-xs text-amber-200">
                      {w}
                    </div>
                  ))}
                </div>
              )}
              <div className="flex justify-end pt-2">
                <button
                  type="button"
                  onClick={() => setSelectedIssueRow(null)}
                  className="px-4 py-1.5 rounded-lg bg-slate-800 text-xs text-white"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}
