import { useEffect, useMemo, useState } from 'react';
import {
  coordToSquare,
  formatSquare,
  isKing,
  pieceOwner,
  sqToRC,
  type BoardMap,
  type DamasMove,
  type PieceCode,
} from '../lib/damas';

export interface ActiveMoveAnimation {
  id: number;
  piece: PieceCode;
  path: number[];
  to: number;
}

interface BoardProps {
  board: BoardMap;
  flipped: boolean;
  canInteract: boolean;
  selectedSquare: number | null;
  pendingPath: number[];
  legalMoves: DamasMove[];
  lastMove: DamasMove | null;
  hasMandatoryCapture: boolean;
  activeAnimation: ActiveMoveAnimation | null;
  onAnimationEnd: (id: number) => void;
  onSquareClick: (sq: number) => void;
}

const HOP_DURATION_MS = 240;

function PieceDisc({
  piece,
  selected,
  movable,
  mustCapture,
  dimmed,
}: {
  piece: PieceCode;
  selected?: boolean;
  movable?: boolean;
  mustCapture?: boolean;
  dimmed?: boolean;
}) {
  const isWhite = pieceOwner(piece) === 'W';
  const king = isKing(piece);

  const shadow = selected
    ? '0 12px 22px rgba(8, 5, 2, 0.62), 0 0 0 3px #fbbf24, 0 0 16px 3px rgba(245, 158, 11, 0.58)'
    : mustCapture
      ? undefined
      : movable
        ? '0 5px 10px rgba(8, 5, 2, 0.52), 0 0 0 2px rgba(245, 158, 11, 0.88), 0 0 10px rgba(245, 158, 11, 0.3)'
        : isWhite
          ? '0 5px 10px rgba(10, 6, 3, 0.42), 0 0 0 1.5px rgba(166, 124, 68, 0.65), inset 0 1px 2px rgba(255, 255, 255, 0.85)'
          : '0 5px 11px rgba(8, 5, 2, 0.58), 0 0 0 1.5px rgba(217, 167, 88, 0.36), inset 0 1px 1px rgba(255, 224, 178, 0.22)';

  return (
    <div
      className={`damas-piece ${isWhite ? 'damas-piece--w' : 'damas-piece--b'} relative flex h-[78%] w-[78%] items-center justify-center rounded-full transition-transform duration-150 ${
        selected ? 'scale-105 -translate-y-0.5' : ''
      } ${mustCapture && !selected ? 'damas-must-capture' : ''} ${
        dimmed ? 'opacity-45' : ''
      }`}
      style={{
        background: isWhite
          ? 'radial-gradient(circle at 32% 26%, #ffffff 0%, #f3e7d2 56%, #d2bc98 100%)'
          : 'radial-gradient(circle at 32% 26%, #594130 0%, #2a1b12 58%, #120a06 100%)',
        boxShadow: shadow,
      }}
    >
      <div
        className={`flex h-[70%] w-[70%] items-center justify-center rounded-full border ${
          isWhite ? 'border-[#b69b74]/70' : 'border-[#d9a758]/35'
        }`}
      >
        {king ? (
          <svg
            viewBox="0 0 24 24"
            className={`h-[68%] w-[68%] ${isWhite ? 'text-[#8b5514]' : 'text-[#f2cb7d]'}`}
            fill="currentColor"
            aria-hidden="true"
          >
            <path d="M4 17.5h16v2H4v-2Zm-.5-9.5 4.2 3.4L12 5.5l4.3 5.9L20.5 8l-1.7 8H5.2L3.5 8Z" />
          </svg>
        ) : (
          <div
            className={`h-[52%] w-[52%] rounded-full border ${
              isWhite ? 'border-[#c3aa85]/55' : 'border-[#d9a758]/25'
            }`}
          />
        )}
      </div>
    </div>
  );
}

function squareToVisualCenter(
  sq: number,
  flipped: boolean
): { x: number; y: number; vRow: number; vCol: number } {
  const { row, col } = sqToRC(sq);
  const vRow = flipped ? 7 - row : row;
  const vCol = flipped ? 7 - col : col;
  return {
    vRow,
    vCol,
    x: vCol * 100 + 50,
    y: vRow * 100 + 50,
  };
}

const STRIPED_DARK_BG = {
  backgroundImage:
    'repeating-linear-gradient(-45deg, #3a271b 0px, #3a271b 5px, #281a12 5px, #281a12 10px)',
};

export function Board({
  board,
  flipped,
  canInteract,
  selectedSquare,
  pendingPath,
  legalMoves,
  lastMove,
  hasMandatoryCapture,
  activeAnimation,
  onAnimationEnd,
  onSquareClick,
}: BoardProps) {
  const [animStep, setAnimStep] = useState(0);

  useEffect(() => {
    if (!activeAnimation || !Array.isArray(activeAnimation.path) || activeAnimation.path.length < 2) {
      return;
    }

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (prefersReduced) {
      const doneTimer = window.setTimeout(() => onAnimationEnd(activeAnimation.id), 0);
      return () => window.clearTimeout(doneTimer);
    }

    const resetTimer = window.setTimeout(() => setAnimStep(0), 0);
    const raf = window.requestAnimationFrame(() => {
      setAnimStep(1);
    });

    const timers: number[] = [resetTimer];
    const totalHops = activeAnimation.path.length - 1;

    for (let hop = 2; hop <= totalHops; hop++) {
      timers.push(
        window.setTimeout(() => {
          setAnimStep(hop);
        }, (hop - 1) * HOP_DURATION_MS)
      );
    }

    timers.push(
      window.setTimeout(() => {
        onAnimationEnd(activeAnimation.id);
      }, totalHops * HOP_DURATION_MS + 20)
    );

    return () => {
      window.cancelAnimationFrame(raf);
      for (const t of timers) window.clearTimeout(t);
    };
  }, [activeAnimation, onAnimationEnd]);

  const {
    movableOrigins,
    mandatoryOrigins,
    candidateTargets,
    candidateFinalTargets,
    capturedInPending,
    candidateCaptureTargets,
    previewCapturePaths,
    activePrefixPoints,
  } = useMemo(() => {
    const movable = new Set<number>();
    const origins = new Set<number>();
    const targets = new Set<number>();
    const finals = new Set<number>();
    const pendingCaptured = new Set<number>();
    const capTargets = new Set<number>();
    const paths: number[][] = [];
    let prefixPts: number[] = [];

    const safeMoves = Array.isArray(legalMoves) ? legalMoves : [];
    const safePending = Array.isArray(pendingPath) ? pendingPath : [];

    if (canInteract) {
      for (const m of safeMoves) {
        movable.add(m.from);
        if (hasMandatoryCapture && Array.isArray(m.captures) && m.captures.length > 0) {
          origins.add(m.from);
        }
      }
    }

    if (canInteract && selectedSquare !== null) {
      const prefix = safePending.length > 0 ? safePending : [selectedSquare];
      const matching = safeMoves.filter((m) => {
        if (!Array.isArray(m.path) || m.path.length < prefix.length) return false;
        for (let i = 0; i < prefix.length; i++) {
          if (m.path[i] !== prefix[i]) return false;
        }
        return true;
      });

      if (prefix.length > 1) {
        prefixPts = prefix;
      }

      for (const m of matching) {
        if (m.path.length > prefix.length) {
          targets.add(m.path[prefix.length]);
        }
        finals.add(m.to);
        const caps = Array.isArray(m.captures) ? m.captures : [];
        if (caps.length > 0) {
          paths.push(m.path.slice(Math.max(0, prefix.length - 1)));
          for (const cSq of caps) {
            capTargets.add(cSq);
          }
        }
        if (prefix.length > 1) {
          const limit = Math.min(prefix.length - 1, caps.length);
          for (let i = 0; i < limit; i++) {
            const cSq = caps[i];
            if (typeof cSq === 'number') {
              pendingCaptured.add(cSq);
            }
          }
        }
      }
    }

    return {
      movableOrigins: movable,
      mandatoryOrigins: origins,
      candidateTargets: targets,
      candidateFinalTargets: finals,
      capturedInPending: pendingCaptured,
      candidateCaptureTargets: capTargets,
      previewCapturePaths: paths,
      activePrefixPoints: prefixPts,
    };
  }, [legalMoves, hasMandatoryCapture, canInteract, selectedSquare, pendingPath]);

  const animCoord = useMemo(() => {
    if (!activeAnimation || !Array.isArray(activeAnimation.path) || activeAnimation.path.length < 2) {
      return null;
    }
    const clampedIdx = Math.max(0, Math.min(activeAnimation.path.length - 1, animStep));
    const sq = activeAnimation.path[clampedIdx];
    if (typeof sq !== 'number') return null;
    return squareToVisualCenter(sq, flipped);
  }, [activeAnimation, animStep, flipped]);

  const rows = [0, 1, 2, 3, 4, 5, 6, 7];
  const cols = [0, 1, 2, 3, 4, 5, 6, 7];

  return (
    <div
      className="damas-board-wrap relative aspect-square max-h-[calc(100dvh-190px)] max-w-full select-none rounded-[14px] border border-[#d9a758]/35 p-1.5 sm:p-3"
      style={{
        width: 'min(100%, calc(100dvh - 190px), 600px)',
        touchAction: 'pan-y',
        background: 'linear-gradient(150deg, #4b3120 0%, #2a1910 55%, #1b100a 100%)',
        boxShadow:
          '0 18px 36px rgba(8, 5, 2, 0.52), inset 0 1px 0 rgba(242, 203, 125, 0.24)',
      }}
    >
      <div className="relative h-full w-full overflow-hidden rounded-[8px] border border-[#d9a758]/30">
        <div className="grid h-full w-full grid-cols-8 grid-rows-8">
          {rows.map((vr) =>
            cols.map((vc) => {
              const logicalRow = flipped ? 7 - vr : vr;
              const logicalCol = flipped ? 7 - vc : vc;
              const sq = coordToSquare(logicalRow, logicalCol);
              const isPlayable = sq !== null;

              if (!isPlayable) {
                return <div key={`${vr}-${vc}`} style={STRIPED_DARK_BG} aria-hidden="true" />;
              }

              const piece = board?.[sq];
              const isSelected = selectedSquare === sq;
              const isLastFrom = lastMove?.from === sq;
              const isLastTo = lastMove?.to === sq;
              const isNextHop = candidateTargets.has(sq);
              const isFinalTarget = candidateFinalTargets.has(sq);
              const isMovable = canInteract && movableOrigins.has(sq);
              const isMustCap =
                mandatoryOrigins.has(sq) && !isSelected && pendingPath.length === 0;
              const isPendingGhost = capturedInPending.has(sq);
              const isCapturePreview = candidateCaptureTargets.has(sq) && !isPendingGhost;
              const isInPendingPath = Array.isArray(pendingPath) && pendingPath.includes(sq);
              const isHiddenForAnim = activeAnimation !== null && activeAnimation.to === sq;
              const isDimmed =
                selectedSquare !== null &&
                piece !== undefined &&
                !isSelected &&
                !isMovable &&
                !isCapturePreview &&
                !isPendingGhost;

              const bgClass = isSelected
                ? 'bg-[#e3be76]'
                : isNextHop && hasMandatoryCapture
                  ? 'bg-[#eccb88]'
                  : isNextHop || isFinalTarget
                    ? 'bg-[#f1dfb3]'
                    : isLastFrom || isLastTo
                      ? 'bg-[#dfc692]'
                      : isInPendingPath
                        ? 'bg-[#e8c682]'
                        : 'bg-[#eadcc3] hover:bg-[#e3d1b2] active:bg-[#d8c3a0]';

              const label = piece
                ? `Square ${formatSquare(sq)}, ${pieceOwner(piece) === 'W' ? 'White' : 'Black'} ${isKing(piece) ? 'Dama' : 'man'}`
                : `Square ${formatSquare(sq)}, empty`;

              return (
                <button
                  key={`${vr}-${vc}`}
                  type="button"
                  onClick={() => onSquareClick(sq)}
                  aria-label={label}
                  aria-pressed={isSelected}
                  style={{ touchAction: 'pan-y' }}
                  className={`damas-square-btn relative flex h-full w-full items-center justify-center transition-colors duration-150 focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 focus-visible:ring-inset ${bgClass} ${
                    !hasMandatoryCapture && (isNextHop || isFinalTarget)
                      ? 'ring-2 ring-inset ring-amber-500/70'
                      : ''
                  } ${canInteract ? 'cursor-pointer active:brightness-95' : 'cursor-default'}`}
                >
                  <span
                    className={`pointer-events-none absolute top-[5%] left-[6%] z-10 rounded-[3px] px-[2px] font-mono text-[8px] font-semibold leading-none tabular-nums sm:text-[10px] ${
                      isLastFrom || isLastTo || isNextHop || isFinalTarget || isSelected
                        ? 'bg-[#3b2618]/20 text-[#2b1a0f]'
                        : 'text-[#5b412c]/90'
                    }`}
                  >
                    {formatSquare(sq)}
                  </span>

                  {(isNextHop || isFinalTarget) && !hasMandatoryCapture && !piece && (
                    <span
                      className="pointer-events-none h-[28%] w-[28%] rounded-full bg-amber-500/95"
                      style={{ boxShadow: '0 0 10px 2px rgba(245, 158, 11, 0.52)' }}
                    />
                  )}

                  {(isNextHop || isFinalTarget) && hasMandatoryCapture && !piece && (
                    <span
                      className={`pointer-events-none flex items-center justify-center rounded-full ${
                        isFinalTarget
                          ? 'h-[52%] w-[52%] border-[2.5px] border-amber-600 bg-amber-400/30 shadow-[0_0_12px_rgba(245,158,11,0.5)]'
                          : 'h-[36%] w-[36%] border-2 border-amber-600/90 bg-amber-300/35'
                      }`}
                    >
                      <span className="h-[34%] w-[34%] rounded-full bg-amber-600" />
                    </span>
                  )}

                  {(isNextHop || isFinalTarget) && piece && (
                    <span className="pointer-events-none absolute inset-[6%] z-20 rounded-full border-2 border-amber-500 shadow-[0_0_9px_rgba(245,158,11,0.6)]" />
                  )}

                  {isCapturePreview && (
                    <span
                      className="pointer-events-none absolute inset-[6%] z-20 rounded-full border-2 border-rose-500/95"
                      style={{
                        boxShadow:
                          '0 0 0 2px rgba(245, 158, 11, 0.38), inset 0 0 8px rgba(244, 63, 94, 0.28)',
                      }}
                    />
                  )}

                  {isPendingGhost && (
                    <span className="pointer-events-none absolute inset-[10%] z-20 rounded-full border-2 border-dashed border-rose-500/85" />
                  )}

                  {piece && !isHiddenForAnim && (
                    <div
                      className={`flex h-full w-full items-center justify-center ${
                        isPendingGhost ? 'opacity-35' : ''
                      }`}
                    >
                      <PieceDisc
                        piece={piece}
                        selected={isSelected}
                        movable={isMovable && (selectedSquare === null || isSelected)}
                        mustCapture={isMustCap}
                        dimmed={isDimmed}
                      />
                    </div>
                  )}
                </button>
              );
            })
          )}
        </div>

        {(previewCapturePaths.length > 0 || activePrefixPoints.length > 1) && (
          <svg
            viewBox="0 0 800 800"
            className="pointer-events-none absolute inset-0 z-10 h-full w-full"
            aria-hidden="true"
          >
            <defs>
              <filter id="damas-path-glow" x="-20%" y="-20%" width="140%" height="140%">
                <feGaussianBlur stdDeviation="4" result="blur" />
                <feMerge>
                  <feMergeNode in="blur" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>

            {previewCapturePaths.map((p, idx) => {
              if (p.length < 2) return null;
              const pts = p
                .map((sq) => {
                  const c = squareToVisualCenter(sq, flipped);
                  return `${c.x},${c.y}`;
                })
                .join(' ');
              const endSq = p[p.length - 1];
              const endC = squareToVisualCenter(endSq, flipped);
              return (
                <g key={`path-${idx}-${p.join('-')}`}>
                  <polyline
                    points={pts}
                    fill="none"
                    stroke="rgba(245, 158, 11, 0.35)"
                    strokeWidth="12"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <polyline
                    points={pts}
                    fill="none"
                    stroke="#fbbf24"
                    strokeWidth="5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeDasharray="14 10"
                    filter="url(#damas-path-glow)"
                    className="damas-capture-dash"
                  />
                  {p.slice(1, -1).map((hopSq) => {
                    const hc = squareToVisualCenter(hopSq, flipped);
                    return (
                      <circle
                        key={`hop-${idx}-${hopSq}`}
                        cx={hc.x}
                        cy={hc.y}
                        r="8"
                        fill="#fde68a"
                        stroke="#78350f"
                        strokeWidth="2.5"
                      />
                    );
                  })}
                  <circle
                    cx={endC.x}
                    cy={endC.y}
                    r="11"
                    fill="#f59e0b"
                    stroke="#fffbeb"
                    strokeWidth="3"
                  />
                </g>
              );
            })}

            {activePrefixPoints.length > 1 && (
              <polyline
                points={activePrefixPoints
                  .map((sq) => {
                    const c = squareToVisualCenter(sq, flipped);
                    return `${c.x},${c.y}`;
                  })
                  .join(' ')}
                fill="none"
                stroke="#f59e0b"
                strokeWidth="7"
                strokeLinecap="round"
                strokeLinejoin="round"
                filter="url(#damas-path-glow)"
              />
            )}
          </svg>
        )}

        {activeAnimation && animCoord && (
          <div
            className="damas-moving-piece pointer-events-none absolute top-0 left-0 z-30 flex h-[12.5%] w-[12.5%] items-center justify-center"
            style={{
              transform: `translate3d(${animCoord.vCol * 100}%, ${animCoord.vRow * 100}%, 0)`,
            }}
            aria-hidden="true"
          >
            <PieceDisc piece={activeAnimation.piece} selected />
          </div>
        )}
      </div>
    </div>
  );
}
