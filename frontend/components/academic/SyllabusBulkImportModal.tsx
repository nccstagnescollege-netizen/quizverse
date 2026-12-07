'use client';

import React, { useState, useMemo, useRef } from 'react';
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
} from 'lucide-react';
import {
  academicService,
  Subject,
  SyllabusBulkImportRow,
  SyllabusBulkImportResult,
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

/**
 * Parse either pipe/CSV delimited lines OR an indented Unit / Chapter / Topic outline
 * into structured SyllabusBulkImportRow entries for live preview and bulk import.
 */
function parseQuickOutlineText(raw: string): SyllabusBulkImportRow[] {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.replace(/\t/g, '  '))
    .filter((l) => l.trim().length > 0);

  if (lines.length === 0) return [];

  // Mode A: Pipe-delimited lines (`Unit | Chapter | Topic` or `U1 | Unit | C1 | Chapter | Topic`)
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
      });
    }
    return rows;
  }

  // Mode B: Indented or prefixed outline (`Unit 1: ...`, `Chapter 1: ...`, `Topic: ...` or bullet nesting)
  const rows: SyllabusBulkImportRow[] = [];
  let currentUnit: { unit_number?: number; unit_name: string } | null = null;
  let currentChapter: { chapter_number?: number; chapter_name: string } | null = null;
  let currentUnitHasChildren = false;
  let currentChapterHasTopics = false;
  let unitCounter = 0;
  let chapterCounter = 0;

  const flushUnitIfLeaf = () => {
    if (currentUnit && !currentUnitHasChildren) {
      rows.push({
        unit_number: currentUnit.unit_number,
        unit_name: currentUnit.unit_name,
      });
    }
  };

  const flushChapterIfLeaf = () => {
    if (currentUnit && currentChapter && !currentChapterHasTopics) {
      rows.push({
        unit_number: currentUnit.unit_number,
        unit_name: currentUnit.unit_name,
        chapter_number: currentChapter.chapter_number,
        chapter_name: currentChapter.chapter_name,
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
      const name = (unitMatch?.[2] || trimmed).trim();
      if (name.length >= 2) {
        currentUnit = { unit_number: parsedNum, unit_name: name };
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
      const cName = (chapMatch?.[2] || trimmed).trim();
      if (cName.length >= 2) {
        currentChapter = { chapter_number: parsedChNum, chapter_name: cName };
        currentUnitHasChildren = true;
        currentChapterHasTopics = false;
      }
      continue;
    }

    const tName = (topicMatch?.[1] || trimmed).trim();
    if (tName.length >= 2) {
      if (!currentChapter) {
        chapterCounter += 1;
        currentChapter = { chapter_number: chapterCounter, chapter_name: 'General' };
        currentUnitHasChildren = true;
      }
      rows.push({
        unit_number: currentUnit.unit_number,
        unit_name: currentUnit.unit_name,
        chapter_number: currentChapter.chapter_number,
        chapter_name: currentChapter.chapter_name,
        topic_name: tName,
      });
      currentChapterHasTopics = true;
      currentUnitHasChildren = true;
    }
  }

  flushChapterIfLeaf();
  flushUnitIfLeaf();
  return rows;
}

export function SyllabusBulkImportModal({
  isOpen,
  onClose,
  subject,
  token,
  onImported,
}: SyllabusBulkImportModalProps) {
  const [mode, setMode] = useState<'file' | 'outline'>('file');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [outlineText, setOutlineText] = useState<string>(OUTLINE_SAMPLE);
  const [importing, setImporting] = useState<boolean>(false);
  const [downloadingFormat, setDownloadingFormat] = useState<'csv' | 'xlsx' | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<SyllabusBulkImportResult | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const previewRows = useMemo(() => parseQuickOutlineText(outlineText), [outlineText]);

  const previewStats = useMemo(() => {
    const units = new Set<string>();
    const chapters = new Set<string>();
    let topics = 0;
    for (const r of previewRows) {
      units.add(r.unit_name.trim().toLowerCase());
      if (r.chapter_name) {
        chapters.add(`${r.unit_name.trim().toLowerCase()}::${r.chapter_name.trim().toLowerCase()}`);
      }
      if (r.topic_name) topics += 1;
    }
    return { units: units.size, chapters: chapters.size, topics };
  }, [previewRows]);

  if (!isOpen) return null;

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

  const handleFileImport = async () => {
    if (!selectedFile) {
      setErrorMsg('Please choose a .csv or .xlsx syllabus file first.');
      return;
    }
    setImporting(true);
    setErrorMsg(null);
    setResult(null);
    try {
      const res = await academicService.bulkImportSyllabusFile(token, subject.id, selectedFile);
      setResult(res);
      await onImported();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Bulk syllabus file import failed.');
    } finally {
      setImporting(false);
    }
  };

  const handleOutlineImport = async () => {
    if (previewRows.length === 0) {
      setErrorMsg('No valid Unit / Chapter / Topic rows detected from your text.');
      return;
    }
    setImporting(true);
    setErrorMsg(null);
    setResult(null);
    try {
      const res = await academicService.bulkImportSyllabusRows(token, subject.id, previewRows);
      setResult(res);
      await onImported();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Bulk syllabus outline import failed.');
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm">
      <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-3xl max-h-[90vh] overflow-y-auto p-5 sm:p-6 space-y-5 shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3">
          <div>
            <h3 className="font-semibold text-white text-base flex items-center gap-2">
              <Upload className="w-4 h-4 text-emerald-400" />
              <span>Bulk Import Syllabus (Units, Chapters &amp; Topics)</span>
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Import entire unit, chapter, and topic hierarchies into{' '}
              <span className="text-cyan-400 font-semibold">
                {subject.subject_code} - {subject.subject_name}
              </span>
              .
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode Switch Tabs */}
        <div className="flex items-center gap-2 border-b border-slate-800 pb-3">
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

        {/* Error Alert */}
        {errorMsg && (
          <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* File Upload Tab */}
        {mode === 'file' && (
          <div className="space-y-4">
            <div className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="text-xs text-slate-300 space-y-0.5">
                <p className="font-semibold text-white">Need the spreadsheet format?</p>
                <p className="text-[11px] text-slate-400">
                  Columns: <span className="font-mono text-slate-300">unit_number, unit_code, unit_name, chapter_number, chapter_code, chapter_name, topic_code, topic_name</span>
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => handleDownloadTemplate('csv')}
                  disabled={downloadingFormat !== null}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 font-medium flex items-center gap-1.5 border border-slate-700"
                >
                  <Download className="w-3.5 h-3.5 text-cyan-400" />
                  <span>{downloadingFormat === 'csv' ? 'Downloading...' : 'CSV Template'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleDownloadTemplate('xlsx')}
                  disabled={downloadingFormat !== null}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 font-medium flex items-center gap-1.5 border border-slate-700"
                >
                  <Download className="w-3.5 h-3.5 text-emerald-400" />
                  <span>{downloadingFormat === 'xlsx' ? 'Downloading...' : 'Excel (.xlsx)'}</span>
                </button>
              </div>
            </div>

            <div
              onClick={() => fileInputRef.current?.click()}
              className="p-8 rounded-2xl border-2 border-dashed border-slate-700 hover:border-brand-500/60 bg-slate-950/60 text-center cursor-pointer transition-colors space-y-2"
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,.xlsx"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0] || null;
                  setSelectedFile(f);
                  setErrorMsg(null);
                  setResult(null);
                }}
              />
              <FileSpreadsheet className="w-9 h-9 text-emerald-400 mx-auto" />
              {selectedFile ? (
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-white">{selectedFile.name}</p>
                  <p className="text-xs text-slate-400">
                    {(selectedFile.size / 1024).toFixed(1)} KB &bull; Click to change file
                  </p>
                </div>
              ) : (
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-slate-200">
                    Click to select a <span className="text-emerald-400">.xlsx</span> or{' '}
                    <span className="text-cyan-400">.csv</span> file
                  </p>
                  <p className="text-xs text-slate-400">
                    Existing units/chapters are automatically matched &amp; reused; new items are created.
                  </p>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Quick Outline / Paste Tab */}
        {mode === 'outline' && (
          <div className="space-y-3">
            <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800 text-[11px] text-slate-300 space-y-1">
              <p className="font-semibold text-white flex items-center gap-1.5">
                <FileText className="w-3.5 h-3.5 text-cyan-400" />
                <span>Supported Paste Formats</span>
              </p>
              <p className="text-slate-400">
                Paste an indented outline (<code className="text-cyan-300">Unit 1: ...</code> / <code className="text-cyan-300">  Chapter 1: ...</code> / <code className="text-cyan-300">    Topic: ...</code>) or pipe-separated rows (<code className="text-emerald-300">Unit Name | Chapter Name | Topic Name</code>).
              </p>
            </div>

            <textarea
              rows={9}
              value={outlineText}
              onChange={(e) => {
                setOutlineText(e.target.value);
                setResult(null);
              }}
              placeholder="Paste your Units, Chapters, and Topics outline..."
              className="w-full rounded-xl bg-slate-950 border border-slate-800 p-3.5 text-xs font-mono text-slate-100 focus:outline-none focus:border-brand-500"
            />

            <div className="flex items-center justify-between flex-wrap gap-2 p-3 rounded-xl bg-slate-950/70 border border-slate-800 text-xs">
              <div className="flex items-center gap-2 text-slate-300">
                <Layers className="w-4 h-4 text-amber-400" />
                <span>Detected Hierarchy Preview:</span>
              </div>
              <div className="flex items-center gap-3 font-mono text-xs">
                <span className="text-amber-300">{previewStats.units} Units</span>
                <span className="text-cyan-300">{previewStats.chapters} Chapters</span>
                <span className="text-emerald-300">{previewStats.topics} Topics</span>
              </div>
            </div>
          </div>
        )}

        {/* Import Result Breakdown */}
        {result && (
          <div
            className={`p-4 rounded-xl border space-y-3 text-xs ${
              result.errors.length === 0
                ? 'bg-emerald-950/30 border-emerald-500/40 text-emerald-200'
                : 'bg-amber-950/30 border-amber-500/40 text-amber-200'
            }`}
          >
            <div className="flex items-center gap-2 font-semibold">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>
                Processed {result.total_rows_processed} row(s) for {result.subject_code}
              </span>
            </div>

            <div className="grid grid-cols-3 gap-2 font-mono text-[11px]">
              <div className="p-2.5 rounded-lg bg-slate-950/70 border border-slate-800">
                <span className="text-slate-400 block">Units</span>
                <span className="text-amber-300 font-bold">
                  +{result.units_created} created
                </span>{' '}
                <span className="text-slate-400">({result.units_reused} reused)</span>
              </div>
              <div className="p-2.5 rounded-lg bg-slate-950/70 border border-slate-800">
                <span className="text-slate-400 block">Chapters</span>
                <span className="text-cyan-300 font-bold">
                  +{result.chapters_created} created
                </span>{' '}
                <span className="text-slate-400">({result.chapters_reused} reused)</span>
              </div>
              <div className="p-2.5 rounded-lg bg-slate-950/70 border border-slate-800">
                <span className="text-slate-400 block">Topics</span>
                <span className="text-emerald-300 font-bold">
                  +{result.topics_created} created
                </span>{' '}
                <span className="text-slate-400">({result.topics_skipped} skipped)</span>
              </div>
            </div>

            {result.errors.length > 0 && (
              <div className="max-h-32 overflow-y-auto p-2.5 rounded-lg bg-rose-950/40 border border-rose-500/30 space-y-1 text-[11px] text-rose-300">
                {result.errors.map((e, i) => (
                  <div key={i}>
                    Row {e.row}: {e.message}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Modal Footer */}
        <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-800">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200"
          >
            {result ? 'Close' : 'Cancel'}
          </button>
          <button
            type="button"
            disabled={importing || (mode === 'file' ? !selectedFile : previewRows.length === 0)}
            onClick={mode === 'file' ? handleFileImport : handleOutlineImport}
            className="px-5 py-2 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 disabled:opacity-50 disabled:cursor-not-allowed text-xs font-semibold text-white flex items-center gap-2 shadow-lg shadow-emerald-500/20"
          >
            {importing ? (
              <>
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                <span>Importing Syllabus...</span>
              </>
            ) : (
              <>
                <Upload className="w-3.5 h-3.5" />
                <span>
                  {mode === 'file'
                    ? 'Upload & Import Syllabus'
                    : `Import ${previewRows.length} Syllabus Rows`}
                </span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
