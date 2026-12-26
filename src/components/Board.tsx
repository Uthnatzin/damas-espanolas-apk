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
    ? '0 10px 18px rgba(15, 10, 6, 0.44), 0 0 0 3px #f59e0b, 0 0 14px 2px rgba(245, 158, 11, 0.5)'
    : mustCapture
      ? undefined // driven by .damas-must-capture pulse keyframes
      : movable
        ? '0 4px 8px rgba(15, 10, 6, 0.34), 0 0 0 2px rgba(245, 158, 11, 0.9), 0 0 8px rgba(245, 158, 11, 0.25)'
        : isWhite
          ? '0 4px 7px rgba(38, 25, 14, 0.32), 0 0 0 1.25px rgba(120, 95, 68, 0.55), inset 0 1px 1px rgba(255, 255, 255, 0.65)'
          : '0 4px 8px rgba(15, 10, 6, 0.42), 0 0 0 1px rgba(20, 15, 12, 0.6), inset 0 1px 1px rgba(255, 255, 255, 0.22)';

  return (
    <div
      className={`damas-piece relative flex h-[78%] w-[78%] items-center justify-center rounded-full transition-transform duration-150 ${
        selected ? 'scale-105 -translate-y-0.5' : ''
      } ${mustCapture && !selected ? 'damas-must-capture' : ''} ${
        dimmed ? 'opacity-55' : ''
      }`}
      style={{
        background: isWhite
          ? 'radial-gradient(circle at 34% 28%, #ffffff 0%, #f4ecdd 54%, #d3c2a4 100%)'
          : 'radial-gradient(circle at 34% 28%, #4b433d 0%, #241e1a 52%, #110d0b 100%)',
        boxShadow: shadow,
      }}
    >
      {/* Concentric lathe ring like traditional wooden draughts men */}
      <div
        className={`flex h-[70%] w-[70%] items-center justify-center rounded-full border ${
          isWhite ? 'border-[#b9a382]/60' : 'border-[#6b5d52]/55'
        }`}
      >
        {king ? (
          <svg
            viewBox="0 0 24 24"
            className={`h-[68%] w-[68%] ${isWhite ? 'text-[#8c5a18]' : 'text-[#e8c37a]'}`}
            fill="currentColor"
            aria-hidden="true"
          >
            <path d="M4 17.5h16v2H4v-2Zm-.5-9.5 4.2 3.4L12 5.5l4.3 5.9L20.5 8l-1.7 8H5.2L3.5 8Z" />
          </svg>
        ) : (
          <div
            className={`h-[52%] w-[52%] rounded-full border ${
              isWhite ? 'border-[#c8b393]/45' : 'border-[#574a40]/45'
            }`}
          />
        )}
      </div>
    </div>
  );
}

function squareToVisualCenter(sq: number, flipped: boolean): { x: number; y: number; vRow: number; vCol: number } {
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
  backgroundImage: 'repeating-linear-gradient(-45deg, #4b3525 0px, #4b3525 5px, #3b281b 5px, #3b281b 10px)',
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
  // GPU per-hop animation state
  const [animStep, setAnimStep] = useState(0);

  useEffect(() => {
    if (!activeAnimation || activeAnimation.path.length < 2) return;

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (prefersReduced) {
      onAnimationEnd(activeAnimation.id);
      return;
    }

    setAnimStep(0);

    // Kick off first hop on next animation frame so GPU transition runs cleanly from origin
    const raf = window.requestAnimationFrame(() => {
      setAnimStep(1);
    });

    const timers: number[] = [];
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

    if (canInteract) {
      for (const m of legalMoves) {
        movable.add(m.from);
        if (hasMandatoryCapture && m.captures.length > 0) {
          origins.add(m.from);
        }
      }
    }

    if (canInteract && selectedSquare !== null) {
      const prefix = pendingPath.length > 0 ? pendingPath : [selectedSquare];
      const matching = legalMoves.filter((m) => {
        if (m.path.length < prefix.length) return false;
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
        if (m.captures.length > 0) {
          paths.push(m.path.slice(prefix.length - 1));
          for (const cSq of m.captures) {
            capTargets.add(cSq);
          }
        }
        if (prefix.length > 1) {
          for (let i = 0; i < prefix.length - 1; i++) {
            pendingCaptured.add(m.captures[i]);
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

  // Compute current GPU transform for animating piece
  const animCoord = useMemo(() => {
    if (!activeAnimation || activeAnimation.path.length < 2) return null;
    const clampedIdx = Math.max(0, Math.min(activeAnimation.path.length - 1, animStep));
    const sq = activeAnimation.path[clampedIdx];
    return squareToVisualCenter(sq, flipped);
  }, [activeAnimation, animStep, flipped]);

  const rows = [0, 1, 2, 3, 4, 5, 6, 7];
  const cols = [0, 1, 2, 3, 4, 5, 6, 7];

  return (
    <div
      className="relative w-full aspect-square rounded-[12px] p-1.5 sm:p-3.5 select-none touch-manipulation"
      style={{
        background: 'linear-gradient(145deg, #4b3628 0%, #342419 100%)',
        boxShadow: '0 14px 30px rgba(32, 21, 13, 0.24), inset 0 1px 0 rgba(255, 244, 224, 0.16)',
      }}
    >
      <div className="relative h-full w-full overflow-hidden rounded-[6px] border border-[#241810]">
        <div className="grid h-full w-full grid-cols-8 grid-rows-8">
          {rows.map((vr) =>
            cols.map((vc) => {
              const logicalRow = flipped ? 7 - vr : vr;
              const logicalCol = flipped ? 7 - vc : vc;
              const sq = coordToSquare(logicalRow, logicalCol);
              const isPlayable = sq !== null;

              if (!isPlayable) {
                return (
                  <div
                    key={`${vr}-${vc}`}
                    style={STRIPED_DARK_BG}
                    aria-hidden="true"
                  />
                );
              }

              const piece = board[sq];
              const isSelected = selectedSquare === sq;
              const isLastFrom = lastMove?.from === sq;
              const isLastTo = lastMove?.to === sq;
              const isNextHop = candidateTargets.has(sq);
              const isFinalTarget = candidateFinalTargets.has(sq);
              const isMovable = canInteract && movableOrigins.has(sq);
              const isMustCap = mandatoryOrigins.has(sq) && !isSelected && pendingPath.length === 0;
              const isPendingGhost = capturedInPending.has(sq);
              const isCapturePreview = candidateCaptureTargets.has(sq) && !isPendingGhost;
              const isInPendingPath = pendingPath.includes(sq);
              const isHiddenForAnim = activeAnimation !== null && activeAnimation.to === sq;
              const isDimmed =
                selectedSquare !== null &&
                piece !== undefined &&
                !isSelected &&
                !isMovable &&
                !isCapturePreview &&
                !isPendingGhost;

              const bgClass = isSelected
                ? 'bg-[#e6c98e]'
                : isNextHop && hasMandatoryCapture
                  ? 'bg-[#eed39d]'
                  : isNextHop || isFinalTarget
                    ? 'bg-[#f4e4bc]'
                    : isLastFrom || isLastTo
                      ? 'bg-[#e8d5ac]'
                      : isInPendingPath
                        ? 'bg-[#edd197]'
                        : 'bg-[#efe6d5] hover:bg-[#e9ddc7] active:bg-[#e2d4ba]';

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
                  className={`damas-square-btn relative flex h-full w-full items-center justify-center touch-manipulation transition-colors duration-150 focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-inset ${bgClass} ${
                    !hasMandatoryCapture && (isNextHop || isFinalTarget)
                      ? 'ring-2 ring-inset ring-amber-500/60'
                      : ''
                  } ${canInteract ? 'cursor-pointer active:brightness-98' : 'cursor-default'}`}
                >
                  {/* Crisp top-left square badge (01-32) on light playable squares */}
                  <span
                    className={`pointer-events-none absolute top-[5%] left-[6%] z-10 rounded-[3px] px-[2px] font-mono text-[8px] sm:text-[10px] leading-none font-semibold tabular-nums ${
                      isLastFrom || isLastTo || isNextHop || isFinalTarget || isSelected
                        ? 'bg-[#4b3525]/15 text-[#3b2719]'
                        : 'text-[#624833]/90'
                    }`}
                  >
                    {formatSquare(sq)}
                  </span>

                  {/* Quiet legal destination: glowing gold dot */}
                  {(isNextHop || isFinalTarget) && !hasMandatoryCapture && !piece && (
                    <span
                      className="pointer-events-none h-[28%] w-[28%] rounded-full bg-amber-500/90"
                      style={{ boxShadow: '0 0 10px 2px rgba(245, 158, 11, 0.45)' }}
                    />
                  )}

                  {/* Capture landing target ring / intermediate hop marker */}
                  {(isNextHop || isFinalTarget) && hasMandatoryCapture && !piece && (
                    <span
                      className={`pointer-events-none flex items-center justify-center rounded-full ${
                        isFinalTarget
                          ? 'h-[52%] w-[52%] border-[2.5px] border-amber-600 bg-amber-400/25 shadow-[0_0_10px_rgba(245,158,11,0.45)]'
                          : 'h-[36%] w-[36%] border-2 border-amber-600/90 bg-amber-300/30'
                      }`}
                    >
                      <span className="h-[34%] w-[34%] rounded-full bg-amber-600" />
                    </span>
                  )}

                  {/* Capture landing ring when looping back onto origin square */}
                  {(isNextHop || isFinalTarget) && piece && (
                    <span className="pointer-events-none absolute inset-[6%] z-20 rounded-full border-2 border-amber-500 shadow-[0_0_8px_rgba(245,158,11,0.55)]" />
                  )}

                  {/* Soft crimson/amber warning ring on captured enemy pieces along candidate paths */}
                  {isCapturePreview && (
                    <span
                      className="pointer-events-none absolute inset-[6%] z-20 rounded-full border-2 border-rose-500/95"
                      style={{
                        boxShadow: '0 0 0 2px rgba(245, 158, 11, 0.35), inset 0 0 8px rgba(244, 63, 94, 0.25)',
                      }}
                    />
                  )}

                  {/* Already jumped pieces during active multi-jump chain */}
                  {isPendingGhost && (
                    <span className="pointer-events-none absolute inset-[10%] z-20 rounded-full border-2 border-dashed border-rose-500/80" />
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

        {/* Dashed/glowing SVG overlay connecting single & multi-jump capture paths */}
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

            {/* Remaining candidate capture routes (dashed animated gold/amber) */}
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

            {/* Already-selected active multi-jump prefix in solid amber */}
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

        {/* GPU-accelerated sliding piece animation overlay (transform: translate3d, 240ms per hop) */}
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
