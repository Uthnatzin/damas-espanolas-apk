import {
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Copy,
  Download,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useState } from 'react';
import {
  ANNOTATION_LABELS,
  BOOK_ANNOTATIONS,
  countPieces,
  formatRecordWithAnnotations,
  type BoardMap,
  type BookAnnotation,
  type GolpeRecord,
  type MoveRecord,
  type PlayerColor,
} from '../lib/damas';

interface SidePanelProps {
  board: BoardMap;
  turn: PlayerColor;
  winner: PlayerColor | 'DRAW' | null;
  hasMandatoryCapture: boolean;
  isLive: boolean;
  studyMode: boolean;
  onToggleStudyMode: () => void;
  flipped: boolean;
  onFlip: () => void;
  onReset: () => void;
  canReset: boolean;
  muted: boolean;
  onToggleMute: () => void;
  history: MoveRecord[];
  replayIndex: number;
  onSetReplayIndex: (idx: number) => void;
  isPlayingReplay: boolean;
  onTogglePlayReplay: () => void;
  presets: GolpeRecord[];
  customGolpes: GolpeRecord[];
  golpeJsonText: string;
  onGolpeJsonTextChange: (val: string) => void;
  onLoadGolpeJson: () => void;
  onSelectGolpe: (g: GolpeRecord) => void;
  onSaveCurrentGolpe: () => void;
  onDeleteCustomGolpe: (id: string) => void;
  onSyncJsonFromBoard: () => void;
  onDownloadJson: () => void;
  golpeFeedback: { type: 'ok' | 'error'; message: string } | null;
  statusNote: string | null;
}

export function SidePanel({
  board,
  turn,
  winner,
  hasMandatoryCapture,
  isLive,
  studyMode,
  onToggleStudyMode,
  flipped,
  onFlip,
  onReset,
  canReset,
  muted,
  onToggleMute,
  history,
  replayIndex,
  onSetReplayIndex,
  isPlayingReplay,
  onTogglePlayReplay,
  presets,
  customGolpes,
  golpeJsonText,
  onGolpeJsonTextChange,
  onLoadGolpeJson,
  onSelectGolpe,
  onSaveCurrentGolpe,
  onDeleteCustomGolpe,
  onSyncJsonFromBoard,
  onDownloadJson,
  golpeFeedback,
  statusNote,
}: SidePanelProps) {
  const [activeTab, setActiveTab] = useState<'moves' | 'golpes'>('moves');
  const [aperturaFilter, setAperturaFilter] = useState<'all' | 'W' | 'B'>('all');
  const [showLegend, setShowLegend] = useState(false);
  const [copiedJson, setCopiedJson] = useState(false);

  const counts = countPieces(board);
  const wTotal = counts.whiteMen + counts.whiteKings;
  const bTotal = counts.blackMen + counts.blackKings;
  const activeMove = replayIndex > 0 && replayIndex <= history.length ? history[replayIndex - 1] : null;

  const filteredPresets = presets.filter((g) => {
    if (aperturaFilter === 'all') return true;
    const inferredSide: PlayerColor = g.side ?? (g.number !== undefined ? (g.number <= 50 ? 'W' : 'B') : g.turn);
    return inferredSide === aperturaFilter;
  });

  const annotationColor = (ann: BookAnnotation, active: boolean): string => {
    if (active) {
      if (ann === '??' || ann === '?') return 'text-red-300';
      if (ann === '!!' || ann === '!' || ann === 'GB') return 'text-amber-300';
      return 'text-[#e8c37a]';
    }
    if (ann === '??' || ann === '?') return 'text-red-700';
    if (ann === '!!' || ann === '!' || ann === 'GB') return 'text-emerald-800';
    if (ann === 'GN' || ann === '+N') return 'text-[#342419]';
    return 'text-[#8c5a18]';
  };

  const handleCopyJson = async () => {
    try {
      await navigator.clipboard.writeText(golpeJsonText);
      setCopiedJson(true);
      setTimeout(() => setCopiedJson(false), 1600);
    } catch {
      // Clipboard blocked in restricted context
    }
  };

  return (
    <aside className="flex w-full min-w-0 flex-col gap-3 overflow-hidden rounded-[10px] border border-[#d6cdc0] bg-[#faf7f2] p-3 sm:p-4">
      {/* Primary actions row: Study / Replay, Flip, Reset, Audio */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onToggleStudyMode}
          className={`h-10 flex-1 whitespace-nowrap rounded-md px-3 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 cursor-pointer sm:h-9 ${
            studyMode
              ? 'bg-[#b45309] text-white hover:bg-[#92400e]'
              : 'border border-[#d6cdc0] bg-white text-[#2f241c] hover:bg-[#f0ebe2]'
          }`}
        >
          Study / Replay{studyMode ? ' (On)' : ''}
        </button>

        <button
          type="button"
          onClick={onFlip}
          title={flipped ? 'Orientation: 01–04 top, 29–32 bottom' : 'Orientation: 32–29 top, 04–01 bottom'}
          className="inline-flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-[#d6cdc0] bg-white px-3 text-xs font-medium text-[#2f241c] transition-colors hover:bg-[#f0ebe2] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 cursor-pointer sm:h-9"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Flip
        </button>

        <button
          type="button"
          onClick={onReset}
          disabled={!canReset}
          className="inline-flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-[#d6cdc0] bg-white px-3 text-xs font-medium text-[#2f241c] transition-colors hover:bg-[#f0ebe2] disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 cursor-pointer sm:h-9"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Reset
        </button>

        <button
          type="button"
          onClick={onToggleMute}
          aria-label={muted ? 'Unmute sounds' : 'Mute sounds'}
          title={muted ? 'Unmute sounds' : 'Mute sounds'}
          className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-[#d6cdc0] bg-white text-[#4f4034] transition-colors hover:bg-[#f0ebe2] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 cursor-pointer sm:h-9 sm:w-9"
        >
          {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
        </button>
      </div>

      {/* Unboxed material & rule summary */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-y border-[#e3dbd0] py-2 text-xs text-[#544639]">
        <div className="font-mono tabular-nums">
          <span>W: {wTotal}</span>
          {counts.whiteKings > 0 && <span className="text-[#8c5a18]"> ({counts.whiteKings}D)</span>}
          <span aria-hidden="true"> · </span>
          <span>B: {bTotal}</span>
          {counts.blackKings > 0 && <span className="text-[#8c5a18]"> ({counts.blackKings}D)</span>}
        </div>
        <div className="font-medium text-[#2f241c]">
          {winner
            ? winner === 'DRAW'
              ? 'Draw (T)'
              : `${winner === 'W' ? 'GB · W' : 'GN · B'} wins`
            : hasMandatoryCapture
              ? `Capture required (${turn})`
              : isLive
                ? `Live · ${turn} to move`
                : `${flipped ? '29–32 bottom' : '04–01 bottom'}`}
        </div>
      </div>

      {activeMove && activeMove.annotations && activeMove.annotations.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 border-b border-[#e3dbd0] pb-2 font-mono text-[11px] text-[#4a3b2e]">
          <span className="font-semibold text-[#231c16]">{formatRecordWithAnnotations(activeMove)}</span>
          <span aria-hidden="true">·</span>
          <span className="font-sans text-[#6e5e4e]">
            {activeMove.annotations.map((a) => ANNOTATION_LABELS[a]).join(', ')}
          </span>
        </div>
      )}

      {statusNote && (
        <p className="rounded-md bg-[#f1eadc] px-2.5 py-1.5 text-xs text-[#69461a]" role="status">
          {statusNote}
        </p>
      )}

      {/* Segmented switcher: Moves | golpes JSON */}
      <div className="flex items-center gap-1 rounded-md bg-[#ece5da] p-1">
        <button
          type="button"
          onClick={() => setActiveTab('moves')}
          className={`flex-1 whitespace-nowrap rounded py-2 text-xs font-semibold transition-colors cursor-pointer sm:py-1.5 ${
            activeTab === 'moves' ? 'bg-white text-[#231c16] shadow-xs' : 'text-[#5c4f42] hover:text-[#231c16]'
          }`}
        >
          Moves ({history.length})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('golpes')}
          className={`flex-1 whitespace-nowrap rounded py-2 text-xs font-semibold transition-colors cursor-pointer sm:py-1.5 ${
            activeTab === 'golpes' ? 'bg-white text-[#231c16] shadow-xs' : 'text-[#5c4f42] hover:text-[#231c16]'
          }`}
        >
          golpes JSON
        </button>
      </div>

      {activeTab === 'moves' ? (
        <div className="flex flex-col gap-3">
          {/* Replay scrubber */}
          <div className="flex items-center justify-between gap-1 rounded-md border border-[#e3dbd0] bg-white px-1.5 py-1 sm:px-2 sm:py-1.5">
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={() => onSetReplayIndex(0)}
                disabled={history.length === 0 || replayIndex === 0}
                aria-label="First position"
                className="inline-flex h-10 w-9 items-center justify-center rounded text-[#4a3c30] hover:bg-[#f0ebe2] active:bg-[#e5dccf] disabled:opacity-35 cursor-pointer disabled:cursor-default sm:h-7 sm:w-7"
              >
                <ChevronsLeft className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => onSetReplayIndex(Math.max(0, replayIndex - 1))}
                disabled={history.length === 0 || replayIndex === 0}
                aria-label="Previous move"
                className="inline-flex h-10 w-9 items-center justify-center rounded text-[#4a3c30] hover:bg-[#f0ebe2] active:bg-[#e5dccf] disabled:opacity-35 cursor-pointer disabled:cursor-default sm:h-7 sm:w-7"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={onTogglePlayReplay}
                disabled={history.length === 0}
                aria-label={isPlayingReplay ? 'Pause replay' : 'Play replay'}
                className="inline-flex h-10 w-9 items-center justify-center rounded text-[#231c16] hover:bg-[#f0ebe2] active:bg-[#e5dccf] disabled:opacity-35 cursor-pointer disabled:cursor-default sm:h-7 sm:w-7"
              >
                {isPlayingReplay ? <Pause className="h-4 w-4 sm:h-3.5 sm:w-3.5" /> : <Play className="h-4 w-4 sm:h-3.5 sm:w-3.5" />}
              </button>
              <button
                type="button"
                onClick={() => onSetReplayIndex(Math.min(history.length, replayIndex + 1))}
                disabled={history.length === 0 || replayIndex >= history.length}
                aria-label="Next move"
                className="inline-flex h-10 w-9 items-center justify-center rounded text-[#4a3c30] hover:bg-[#f0ebe2] active:bg-[#e5dccf] disabled:opacity-35 cursor-pointer disabled:cursor-default sm:h-7 sm:w-7"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => onSetReplayIndex(history.length)}
                disabled={history.length === 0 || replayIndex >= history.length}
                aria-label="Latest move"
                className="inline-flex h-10 w-9 items-center justify-center rounded text-[#4a3c30] hover:bg-[#f0ebe2] active:bg-[#e5dccf] disabled:opacity-35 cursor-pointer disabled:cursor-default sm:h-7 sm:w-7"
              >
                <ChevronsRight className="h-4 w-4" />
              </button>
            </div>
            <div className="flex shrink-0 items-center gap-2 pr-1 sm:pr-0">
              <button
                type="button"
                onClick={() => setShowLegend((s) => !s)}
                className="py-1.5 text-[11px] font-medium text-[#6e563f] underline-offset-2 hover:text-[#231c16] hover:underline cursor-pointer sm:py-0"
              >
                {showLegend ? 'Hide key' : 'Symbols'}
              </button>
              <span className="font-mono text-[11px] tabular-nums text-[#695a4b]">
                Ply {replayIndex}/{history.length}
              </span>
            </div>
          </div>

          {showLegend && (
            <div className="grid grid-cols-2 gap-x-3 gap-y-1 rounded-md border border-[#e3dbd0] bg-white px-2.5 py-2 text-[10px] text-[#4d3f32]">
              {BOOK_ANNOTATIONS.map((sym) => (
                <div key={sym} className="flex items-baseline gap-1.5 truncate">
                  <span className="shrink-0 font-mono font-semibold text-[#231c16]">{sym}</span>
                  <span className="truncate text-[#6e5e4e]">{ANNOTATION_LABELS[sym]}</span>
                </div>
              ))}
            </div>
          )}

          {/* Scrollable move notation log */}
          <div className="damas-scroll h-[220px] sm:h-[260px] overflow-y-auto rounded-md border border-[#e3dbd0] bg-white p-2">
            {history.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-1 text-center text-xs text-[#7c6d5e]">
                <p>No moves yet.</p>
                <p>{isLive ? 'Waiting for the first move.' : 'Tap a piece or load a golpe in Study / Replay.'}</p>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-1.5 sm:gap-1">
                {history.map((rec, i) => {
                  const ply = i + 1;
                  const active = replayIndex === ply;
                  const anns = rec.annotations ?? [];
                  return (
                    <button
                      key={`${ply}-${rec.notation}`}
                      type="button"
                      onClick={() => onSetReplayIndex(ply)}
                      title={
                        anns.length > 0
                          ? `${rec.notation} — ${anns.map((a) => `${a}: ${ANNOTATION_LABELS[a]}`).join('; ')}`
                          : rec.notation
                      }
                      className={`flex min-h-[36px] sm:min-h-0 items-center justify-between gap-1 rounded px-2 py-1.5 sm:py-1 text-left font-mono text-[11px] tabular-nums transition-colors cursor-pointer ${
                        active
                          ? 'bg-[#342419] text-[#faf7f2]'
                          : 'text-[#2e241c] hover:bg-[#f2ece2]'
                      }`}
                    >
                      <span className={active ? 'shrink-0 text-[#e8c37a]' : 'shrink-0 text-[#8c7e70]'}>
                        {ply}.{rec.player}
                      </span>
                      <span className="truncate font-medium">
                        {rec.notation}
                        {anns.map((ann, idx) => (
                          <span
                            key={`${ann}-${idx}`}
                            className={`ml-0.5 font-semibold ${annotationColor(ann, active)}`}
                          >
                            {['!', '!!', '?', '??', '?!', '!?', '**'].includes(ann) ? ann : ` ${ann}`}
                          </span>
                        ))}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          {/* Apertura range filter: 1-50 (White attacks) / 51-100 (Black attacks) */}
          <div className="flex items-center gap-1 rounded-md bg-[#ece5da] p-0.5 text-[11px]">
            {(
              [
                ['all', 'All'],
                ['W', 'Ap. 1–50 (W)'],
                ['B', 'Ap. 51–100 (N)'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setAperturaFilter(key)}
                className={`flex-1 whitespace-nowrap rounded py-2 sm:py-1 font-medium transition-colors cursor-pointer ${
                  aperturaFilter === key
                    ? 'bg-white text-[#231c16] shadow-xs'
                    : 'text-[#5c4f42] hover:text-[#231c16]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* Presets */}
          <div className="flex flex-wrap gap-1.5">
            {filteredPresets.map((g) => (
              <button
                key={g.id}
                type="button"
                onClick={() => onSelectGolpe(g)}
                title={g.description}
                className="rounded border border-[#d6cdc0] bg-white px-2.5 py-2 sm:px-2 sm:py-1 text-[11px] font-medium text-[#3b2e24] transition-colors hover:border-[#8c6b4d] hover:bg-[#f5efe6] cursor-pointer"
              >
                {g.name}
                {g.evaluation && (
                  <span className="ml-1 font-mono text-[10px] text-[#8c5a18]">{g.evaluation}</span>
                )}
              </button>
            ))}
          </div>

          {customGolpes.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {customGolpes.map((g) => (
                <div
                  key={g.id}
                  className="inline-flex items-center rounded border border-[#ccbca6] bg-[#f4ede2] text-[11px]"
                >
                  <button
                    type="button"
                    onClick={() => onSelectGolpe(g)}
                    className="px-2.5 py-2 sm:px-2 sm:py-1 font-medium text-[#3b2e24] hover:text-[#1f1711] cursor-pointer"
                  >
                    {g.name}
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteCustomGolpe(g.id)}
                    aria-label={`Delete ${g.name}`}
                    className="px-2 py-2 sm:px-1.5 sm:py-1 text-[#7a6959] hover:text-red-700 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5 sm:h-3 sm:w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <textarea
            value={golpeJsonText}
            onChange={(e) => onGolpeJsonTextChange(e.target.value)}
            aria-label="golpes JSON editor"
            spellCheck={false}
            rows={8}
            className="damas-scroll w-full resize-none rounded-md border border-[#d6cdc0] bg-white p-2.5 font-mono text-[13px] sm:text-[11px] leading-relaxed text-[#231c16] focus:border-[#6e4f34] focus:outline-none focus:ring-2 focus:ring-[#6e4f34]/20"
          />

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={onLoadGolpeJson}
              className="h-10 sm:h-8 rounded-md bg-[#342419] px-3 text-xs font-semibold text-[#faf7f2] hover:bg-[#4b3628] cursor-pointer"
            >
              Load JSON
            </button>
            <button
              type="button"
              onClick={onSyncJsonFromBoard}
              className="h-10 sm:h-8 rounded-md border border-[#d6cdc0] bg-white px-2.5 text-xs font-medium text-[#2f241c] hover:bg-[#f0ebe2] cursor-pointer"
            >
              From Board
            </button>
            <button
              type="button"
              onClick={onSaveCurrentGolpe}
              className="inline-flex h-10 sm:h-8 items-center gap-1 rounded-md border border-[#d6cdc0] bg-white px-2.5 text-xs font-medium text-[#2f241c] hover:bg-[#f0ebe2] cursor-pointer"
            >
              <Save className="h-3.5 w-3.5" />
              Save
            </button>
            <button
              type="button"
              onClick={handleCopyJson}
              className="inline-flex h-10 sm:h-8 items-center gap-1 rounded-md border border-[#d6cdc0] bg-white px-2.5 text-xs font-medium text-[#2f241c] hover:bg-[#f0ebe2] cursor-pointer"
              title="Copy JSON"
            >
              <Copy className="h-3.5 w-3.5" />
              {copiedJson ? 'Copied' : 'Copy'}
            </button>
            <button
              type="button"
              onClick={onDownloadJson}
              aria-label="Download JSON"
              title="Download JSON"
              className="inline-flex h-10 w-10 sm:h-8 sm:w-8 items-center justify-center rounded-md border border-[#d6cdc0] bg-white text-[#2f241c] hover:bg-[#f0ebe2] cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" />
            </button>
          </div>

          {golpeFeedback && (
            <p
              className={`rounded-md px-2.5 py-1.5 text-xs ${
                golpeFeedback.type === 'error'
                  ? 'bg-red-50 text-red-800 border border-red-200'
                  : 'bg-emerald-50 text-emerald-800 border border-emerald-200'
              }`}
              role="status"
            >
              {golpeFeedback.message}
            </p>
          )}
        </div>
      )}
    </aside>
  );
}
