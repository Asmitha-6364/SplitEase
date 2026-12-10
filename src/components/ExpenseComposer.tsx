'use client';

import { useState } from 'react';
import type { ParseExpenseResult } from '@/ai/postProcessor';
import { ExpenseConfirmationModal } from './ExpenseConfirmationModal';
import { ManualExpenseForm } from './ManualExpenseForm';

interface MemberOption {
  id: string;
  displayName: string;
  status: string;
}

interface ExpenseComposerProps {
  groupId: string;
  members: MemberOption[];
  onSaved: () => Promise<void> | void;
}

export function ExpenseComposer({ groupId, members, onSaved }: ExpenseComposerProps) {
  const [rawText, setRawText] = useState('');
  const [parsing, setParsing] = useState(false);
  const [parseResult, setParseResult] = useState<ParseExpenseResult | null>(null);
  const [showManual, setShowManual] = useState(false);
  const [manualTitle, setManualTitle] = useState('');
  const [manualAmount, setManualAmount] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function handleParse(e: React.FormEvent) {
    e.preventDefault();
    if (!rawText.trim()) return;
    setError(null);
    setParsing(true);
    try {
      const res = await fetch(`/api/groups/${groupId}/expenses/parse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawText }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data?.error?.message ?? 'Failed to parse expense');
        return;
      }
      setParseResult(data as ParseExpenseResult);
      if (data.status === 'AI_UNAVAILABLE') {
        setManualTitle(data.partialHint?.title ?? rawText.slice(0, 80));
        setManualAmount(
          data.partialHint?.totalAmountPaise ? String(data.partialHint.totalAmountPaise / 100) : '',
        );
        setShowManual(true);
      } else {
        setShowManual(false);
      }
    } catch {
      setError('Network error; switching to manual form.');
      setShowManual(true);
    } finally {
      setParsing(false);
    }
  }

  return (
    <div className="space-y-4">
      <form
        onSubmit={handleParse}
        className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold text-slate-900">Quick Natural-Language Entry</h2>
          <button
            type="button"
            onClick={() => setShowManual((v) => !v)}
            className="text-xs font-medium text-indigo-700 hover:underline"
          >
            {showManual ? 'Hide Manual Form' : 'Use Manual Form'}
          </button>
        </div>

        <div className="flex gap-2">
          <input
            type="text"
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
            placeholder='e.g. "Rahul paid 800 for dinner, split among all" or "राहुल ने २०० दिए"'
            className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={parsing}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            {parsing ? 'Parsing...' : 'Parse'}
          </button>
        </div>

        {error && <p className="text-sm text-red-600">{error}</p>}

        {parseResult?.status === 'INVALID_VALUE' && (
          <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
            {parseResult.message}
          </p>
        )}

        {parseResult?.status === 'AI_UNAVAILABLE' && (
          <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
            {parseResult.message}
          </p>
        )}

        {parseResult?.status === 'NEEDS_CLARIFICATION' && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 space-y-2">
            <p className="font-semibold">Need clarification before creating draft:</p>
            <ul className="list-disc pl-5 space-y-1">
              {parseResult.questions.map((q, idx) => (
                <li key={idx}>
                  {q.message}
                  {q.code === 'AMBIGUOUS_MEMBER' && (
                    <span className="ml-1 text-xs text-slate-700">
                      (Candidates: {q.candidates.map((c) => c.displayName).join(', ')})
                    </span>
                  )}
                </li>
              ))}
            </ul>
            <button
              type="button"
              onClick={() => {
                setManualTitle(parseResult.partialHint.title);
                setManualAmount(
                  parseResult.partialHint.totalAmountPaise
                    ? String(parseResult.partialHint.totalAmountPaise / 100)
                    : '',
                );
                setShowManual(true);
              }}
              className="text-xs font-medium text-indigo-700 hover:underline"
            >
              Complete in Manual Form →
            </button>
          </div>
        )}
      </form>

      {parseResult?.status === 'READY_FOR_CONFIRMATION' && !showManual && (
        <ExpenseConfirmationModal
          groupId={groupId}
          draft={parseResult.draft}
          warnings={parseResult.warnings}
          requiresWarningAck={parseResult.requiresWarningAck}
          onSaved={async () => {
            setParseResult(null);
            setRawText('');
            await onSaved();
          }}
          onCancel={() => setParseResult(null)}
          onSwitchToManual={(title, amount) => {
            setManualTitle(title);
            setManualAmount(amount);
            setShowManual(true);
          }}
        />
      )}

      {showManual && (
        <ManualExpenseForm
          groupId={groupId}
          members={members}
          initialTitle={manualTitle}
          initialAmountRupees={manualAmount}
          initialRawInput={rawText || undefined}
          onCreated={async () => {
            setShowManual(false);
            setRawText('');
            setParseResult(null);
            await onSaved();
          }}
        />
      )}
    </div>
  );
}
