/**
 * Upload Images -> "Upload Document": turns a labelled Word file into a spreadsheet that matches the
 * placeholders on the images. The downloaded sheet is then uploaded with the normal spreadsheet button.
 */

import React, { useRef, useState } from 'react';
import { Download, FileText } from 'lucide-react';
import * as XLSX from 'xlsx';
import { Project } from '../types';
import { parseDocxFile, checkPagination } from '../utils/docxParser';
import { buildLabelSheet, LabelSheet } from '../utils/labelDocument';

const textFields = (boxes: Project['template']) =>
  boxes.filter((b) => !b.elementType || b.elementType === 'text').map((b) => b.fieldLabel);

export const DocumentToSheet: React.FC<{ project: Project }> = ({ project }) => {
  const [sheet, setSheet] = useState<(LabelSheet & { name: string }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const read = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setSheet(null);
    setError(null);
    if (/\.doc$/i.test(file.name)) {
      setError('Old .doc files cannot be read on a phone. Open it in Google Docs or Word, save it as .docx, then upload that.');
      return;
    }
    setBusy(true);
    try {
      const scan = await parseDocxFile(file, file.name);
      const images = project.pages.map((p) => textFields(p.textBoxes?.length ? p.textBoxes : project.template));
      const built = buildLabelSheet(scan.pages, images);
      // The page count Word saved must not be higher than the pages found
      const pages = checkPagination(scan, scan.pages.length);
      built.errors.push(...pages.problems);
      setSheet({ ...built, name: file.name.replace(/\.[^/.]+$/, '') });
    } catch (err: any) {
      setError(err.message || 'Could not read that document.');
    } finally {
      setBusy(false);
    }
  };

  const download = () => {
    if (!sheet) return;
    const ws = XLSX.utils.json_to_sheet(sheet.rows, { header: sheet.headers });
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Document Content');
    XLSX.writeFile(wb, `${sheet.name}_spreadsheet.xlsx`);
  };

  return (
    <div className="bg-[#121217] border border-[#2A2A38] rounded-2xl p-3.5 space-y-2">
      <input ref={inputRef} type="file" accept=".docx,.doc" onChange={read} className="hidden" />
      <button
        onClick={() => inputRef.current?.click()}
        disabled={busy}
        className="w-full min-h-[44px] flex items-center justify-center gap-2 bg-[#21212A] rounded-xl text-sm font-semibold text-[#FFF8E7] disabled:opacity-50"
      >
        <FileText className="w-4 h-4 text-[#D4AF37]" />
        {busy ? 'Reading…' : 'Upload Document (make a spreadsheet)'}
      </button>
      <p className="text-[11px] text-[#FFF8E7]/60">
        Write one page per design and start each item with its placeholder name, like “Title: …”.
      </p>

      {error && <div className="text-xs text-red-300">{error}</div>}

      {sheet && (
        <div className="space-y-2 text-xs">
          <div className="text-[#FFF8E7]">
            {sheet.rows.length} row(s): {sheet.headers.join(', ') || 'no columns'}
          </div>
          {sheet.errors.length > 0 && (
            <div className="max-h-40 overflow-y-auto text-red-300">
              <div className="font-bold">Fix these in your document, then upload it again:</div>
              {sheet.errors.map((m, i) => (
                <div key={i}>{m}</div>
              ))}
            </div>
          )}
          {sheet.warnings.length > 0 && (
            <div className="max-h-32 overflow-y-auto text-amber-300">
              {sheet.warnings.map((m, i) => (
                <div key={i}>{m}</div>
              ))}
            </div>
          )}
          {sheet.errors.length === 0 && (
            <button
              onClick={download}
              className="w-full min-h-[44px] flex items-center justify-center gap-2 bg-[#D4AF37] text-[#0B0B0F] font-bold rounded-xl"
            >
              <Download className="w-4 h-4" />
              Download spreadsheet, then upload it above
            </button>
          )}
        </div>
      )}
    </div>
  );
};
