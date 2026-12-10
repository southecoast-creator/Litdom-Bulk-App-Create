/**
 * Uploaded fonts, one row per family. The arrow opens that family's versions.
 */

import React, { useState } from 'react';
import { Check, ChevronRight, Trash2 } from 'lucide-react';
import { StoredFontRecord } from '../types';
import { groupFontFamilies, primaryFace } from '../utils/fontFamilies';

interface CustomFontListProps {
  fonts: StoredFontRecord[];
  selectedFontFamily?: string;
  onSelect: (faceName: string) => void;
  onDelete?: (id: string) => void;
}

export const CustomFontList: React.FC<CustomFontListProps> = ({ fonts, selectedFontFamily, onSelect, onDelete }) => {
  const [openFamily, setOpenFamily] = useState<string | null>(null);

  const rowClass = (selected: boolean) =>
    `w-full rounded-xl flex items-center justify-between transition-colors ${
      selected ? 'bg-[#D4AF37] text-[#0B0B0F] font-bold' : 'text-[#FFF8E7] bg-[#121217]/50 hover:bg-[#21212A]'
    }`;

  const nameButton = (face: StoredFontRecord, label: string, selected: boolean) => (
    <button
      type="button"
      onClick={() => onSelect(face.familyName)}
      className="flex-1 min-w-0 min-h-[40px] px-3 py-2 text-left text-sm flex items-center justify-between gap-2"
    >
      <span className="truncate" style={{ fontFamily: `"${face.familyName}", sans-serif` }}>
        {label}
      </span>
      {selected && <Check className="w-4 h-4 shrink-0" />}
    </button>
  );

  const deleteButton = (face: StoredFontRecord) =>
    onDelete && (
      <button
        type="button"
        onClick={() => onDelete(face.id)}
        className="min-h-[40px] min-w-[36px] flex items-center justify-center opacity-50 hover:opacity-100 hover:text-red-400"
        title="Delete this font file"
      >
        <Trash2 className="w-3.5 h-3.5" />
      </button>
    );

  return (
    <div className="space-y-1">
      {groupFontFamilies(fonts).map(({ family, faces }) => {
        const hasSelected = faces.some((f) => f.familyName === selectedFontFamily);
        const isOpen = openFamily === family;
        const single = faces.length === 1;
        return (
          <div key={family}>
            <div className={rowClass(hasSelected)}>
              {nameButton(primaryFace(faces), single ? faces[0].familyName : family, hasSelected)}
              {single ? (
                deleteButton(faces[0])
              ) : (
                <button
                  type="button"
                  onClick={() => setOpenFamily(isOpen ? null : family)}
                  className="min-h-[40px] min-w-[56px] flex items-center justify-center gap-1 text-[11px]"
                  aria-expanded={isOpen}
                  aria-label={`Show versions of ${family}`}
                >
                  <span className="opacity-60">{faces.length}</span>
                  <ChevronRight className={`w-4 h-4 transition-transform ${isOpen ? 'rotate-90' : ''}`} />
                </button>
              )}
            </div>
            {!single && isOpen && (
              <div className="ml-4 mt-1 space-y-1 border-l border-[#333342] pl-2">
                {faces.map((face) => {
                  const selected = face.familyName === selectedFontFamily;
                  return (
                    <div key={face.id} className={rowClass(selected)}>
                      {nameButton(face, face.variant || 'Regular', selected)}
                      {deleteButton(face)}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};
