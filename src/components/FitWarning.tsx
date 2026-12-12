import React, { useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { DesignPage, TextBoxTemplate } from '../types';
import { findFitProblems } from '../utils/fitCheck';

/** Lists the pages where text does not fit. Shows nothing when everything fits. */
export const FitWarning: React.FC<{ pages: DesignPage[]; template: TextBoxTemplate[]; indices?: number[] }> = ({
  pages,
  template,
  indices,
}) => {
  const [problems, setProblems] = useState<string[]>([]);
  const key = indices?.join(',') ?? 'all';

  useEffect(() => {
    let alive = true;
    findFitProblems(pages, template, indices)
      .then((p) => alive && setProblems(p))
      .catch(() => alive && setProblems(['Could not check whether the text fits. Look through the pages before you download.']));
    return () => {
      alive = false;
    };
  }, [pages, template, key]);

  if (problems.length === 0) return null;
  return (
    <div className="p-3 bg-amber-950 border border-amber-500/60 rounded-xl text-xs text-amber-100 max-h-32 overflow-y-auto">
      <div className="font-bold mb-1 flex items-center gap-1.5">
        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
        Check these before downloading
      </div>
      {problems.map((p, i) => (
        <div key={i}>{p}</div>
      ))}
    </div>
  );
};
