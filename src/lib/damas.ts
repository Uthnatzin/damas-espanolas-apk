export type PlayerColor = 'B' | 'W';
export type PieceCode = 'w' | 'W' | 'b' | 'B';
export type BoardMap = Record<number, PieceCode>;

export const BOOK_ANNOTATIONS = [
  '!!',
  '??',
  '?!',
  '!?',
  '**',
  'B=N',
  'GB',
  'GN',
  '+B',
  '+N',
  '+1',
  '+2',
  '!',
  '?',
  'T',
] as const;

export type BookAnnotation = (typeof BOOK_ANNOTATIONS)[number];

export const ANNOTATION_LABELS: Record<BookAnnotation, string> = {
  '!': 'Good move',
  '!!': 'Brilliant / winning move',
  '?': 'Mistake',
  '??': 'Blunder',
  '?!': 'Dubious move',
  '!?': 'Interesting move',
  GB: 'White wins (Ganancia Blancas)',
  GN: 'Black wins (Ganancia Negras)',
  T: 'Draw (Tablas)',
  '+B': 'Advantage White',
  '+N': 'Advantage Black',
  'B=N': 'Equal position',
  '+1': 'White +1 man advantage',
  '+2': 'White +2 men advantage',
  '**': 'Forced / decisive golpe',
};

export interface ParsedMoveToken {
  raw: string;
  movePart: string;
  path: number[];
  isCapture: boolean;
  separator: '*' | 'x' | '-';
  annotations: BookAnnotation[];
}

export interface DamasMove {
  from: number;
  to: number;
  path: number[];
  captures: number[];
  capturedKings: number;
  promoted: boolean;
  notation: string;
  annotations?: BookAnnotation[];
}

export interface GameSnapshot {
  board: BoardMap;
  turn: PlayerColor;
  winner: PlayerColor | 'DRAW' | null;
  lastMove: DamasMove | null;
}

export interface MoveRecord extends DamasMove {
  player: PlayerColor;
  ply: number;
  boardAfter: BoardMap;
  annotations?: BookAnnotation[];
}

export interface GolpeRecord {
  id: string;
  number?: number;
  side?: PlayerColor;
  name: string;
  description?: string;
  evaluation?: string;
  turn: PlayerColor;
  board: BoardMap;
  moves: string[];
  tags?: string[];
}

export const ALL_SQUARES: number[] = Array.from({ length: 32 }, (_, i) => i + 1);

export function formatSquare(sq: number): string {
  return String(sq).padStart(2, '0');
}

export const SQ_TO_RC: Readonly<Record<number, Readonly<{ row: number; col: number }>>> = {
  32: { row: 0, col: 0 }, 31: { row: 0, col: 2 }, 30: { row: 0, col: 4 }, 29: { row: 0, col: 6 },
  28: { row: 1, col: 1 }, 27: { row: 1, col: 3 }, 26: { row: 1, col: 5 }, 25: { row: 1, col: 7 },
  24: { row: 2, col: 0 }, 23: { row: 2, col: 2 }, 22: { row: 2, col: 4 }, 21: { row: 2, col: 6 },
  20: { row: 3, col: 1 }, 19: { row: 3, col: 3 }, 18: { row: 3, col: 5 }, 17: { row: 3, col: 7 },
  16: { row: 4, col: 0 }, 15: { row: 4, col: 2 }, 14: { row: 4, col: 4 }, 13: { row: 4, col: 6 },
  12: { row: 5, col: 1 }, 11: { row: 5, col: 3 }, 10: { row: 5, col: 5 },  9: { row: 5, col: 7 },
   8: { row: 6, col: 0 },  7: { row: 6, col: 2 },  6: { row: 6, col: 4 },  5: { row: 6, col: 6 },
   4: { row: 7, col: 1 },  3: { row: 7, col: 3 },  2: { row: 7, col: 5 },  1: { row: 7, col: 7 },
};

export function sqToRC(sq: number): { row: number; col: number } {
  const entry = SQ_TO_RC[sq];
  if (entry) return { row: entry.row, col: entry.col };
  const inv = 32 - sq;
  const row = Math.floor(inv / 4);
  const col = (inv % 4) * 2 + (row % 2 === 0 ? 0 : 1);
  return { row, col };
}

export function squareToCoord(sq: number): { row: number; col: number } {
  return sqToRC(sq);
}

export function coordToSquare(row: number, col: number): number | null {
  if (row < 0 || row > 7 || col < 0 || col > 7) return null;
  if ((row + col) % 2 !== 0) return null;
  return 32 - (row * 4 + Math.floor(col / 2));
}

export function pieceOwner(piece: PieceCode): PlayerColor {
  return piece === 'w' || piece === 'W' ? 'W' : 'B';
}

export function isKing(piece: PieceCode): boolean {
  return piece === 'W' || piece === 'B';
}

export function opponentOf(color: PlayerColor): PlayerColor {
  return color === 'W' ? 'B' : 'W';
}

export function cloneBoard(board: BoardMap): BoardMap {
  if (!board || typeof board !== 'object') return {};
  return { ...board };
}

export function createInitialBoard(): BoardMap {
  const board: BoardMap = {};
  for (let sq = 21; sq <= 32; sq++) {
    board[sq] = 'w';
  }
  for (let sq = 1; sq <= 12; sq++) {
    board[sq] = 'b';
  }
  return board;
}

export function createInitialSnapshot(): GameSnapshot {
  return {
    board: createInitialBoard(),
    turn: 'W',
    winner: null,
    lastMove: null,
  };
}

export function formatMoveNotation(
  path: number[],
  isCapture: boolean,
  captureSep: '*' | 'x' = '*'
): string {
  const safePath = Array.isArray(path) ? path : [];
  const sep = isCapture ? captureSep : '-';
  return safePath.map(formatSquare).join(sep);
}

const ANNOTATION_REGEX =
  /^(!!|\?\?|\?!|!\?|\*\*|B=N|GB|GN|\+B|\+N|\+1|\+2|!|\?|T)(?=$|[\s,;()!?\*+\-])/;

export function parseBookMoveToken(raw: string): ParsedMoveToken | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const coreMatch = trimmed.match(/^(\d{1,2}(?:\s*[*xX×\-]\s*\d{1,2})+)/);
  if (!coreMatch) return null;

  const movePartRaw = coreMatch[1].replace(/\s+/g, '');
  const isCapture = /[*xX×]/.test(movePartRaw);
  const separator: '*' | 'x' | '-' = movePartRaw.includes('*')
    ? '*'
    : /[xX×]/.test(movePartRaw)
      ? 'x'
      : '-';

  const parts = movePartRaw.split(/[*xX×\-]/).filter(Boolean);
  if (parts.length < 2) return null;

  const path = parts.map((p) => Number.parseInt(p, 10));
  if (path.some((n) => !Number.isInteger(n) || n < 1 || n > 32)) return null;

  const annotations: BookAnnotation[] = [];
  let rest = trimmed.slice(coreMatch[0].length);
  let guard = 0;
  while (rest.length > 0 && guard < 12) {
    guard++;
    rest = rest.replace(/^[\s,;()]+/, '');
    if (!rest) break;
    const match = rest.match(ANNOTATION_REGEX);
    if (!match) {
      rest = rest.slice(1);
      continue;
    }
    const token = match[1] as BookAnnotation;
    annotations.push(token);
    rest = rest.slice(token.length);
  }

  return {
    raw: trimmed,
    movePart: path.map(formatSquare).join(separator),
    path,
    isCapture,
    separator,
    annotations,
  };
}

export function parseMoveNotation(
  notation: string
): { path: number[]; isCapture: boolean; annotations: BookAnnotation[] } | null {
  const token = parseBookMoveToken(notation);
  if (!token) return null;
  return {
    path: token.path,
    isCapture: token.isCapture,
    annotations: token.annotations,
  };
}

export function formatRecordWithAnnotations(record: {
  notation: string;
  annotations?: BookAnnotation[];
}): string {
  if (!record.annotations || record.annotations.length === 0) return record.notation;
  const symbolic = record.annotations
    .filter((a) => ['!', '!!', '?', '??', '?!', '!?', '**'].includes(a))
    .join('');
  const evals = record.annotations
    .filter((a) => !['!', '!!', '?', '??', '?!', '!?', '**'].includes(a))
    .join(' ');
  return `${record.notation}${symbolic}${evals ? ` ${evals}` : ''}`;
}

const ALL_DIAGS: ReadonlyArray<[number, number]> = [
  [-1, -1],
  [-1, 1],
  [1, -1],
  [1, 1],
];

function forwardDirs(color: PlayerColor): ReadonlyArray<[number, number]> {
  return color === 'W'
    ? [
        [1, -1],
        [1, 1],
      ]
    : [
        [-1, -1],
        [-1, 1],
      ];
}

function shouldPromote(color: PlayerColor, sq: number): boolean {
  const { row } = squareToCoord(sq);
  return color === 'W' ? row === 7 : row === 0;
}

function generateManCaptures(
  board: BoardMap,
  startSq: number,
  color: PlayerColor,
  path: number[],
  captures: number[],
  capturedKings: number,
  capturedSet: Set<number>,
  results: DamasMove[]
): void {
  const { row, col } = squareToCoord(startSq);
  let extended = false;

  for (const [dr, dc] of forwardDirs(color)) {
    const midSq = coordToSquare(row + dr, col + dc);
    const landSq = coordToSquare(row + dr * 2, col + dc * 2);
    if (midSq === null || landSq === null) continue;
    if (capturedSet.has(midSq)) continue;

    const midPiece = board[midSq];
    if (!midPiece || pieceOwner(midPiece) === color) continue;

    const landOccupied = board[landSq] !== undefined && landSq !== path[0];
    if (landOccupied) continue;

    extended = true;
    capturedSet.add(midSq);
    generateManCaptures(
      board,
      landSq,
      color,
      [...path, landSq],
      [...captures, midSq],
      capturedKings + (isKing(midPiece) ? 1 : 0),
      capturedSet,
      results
    );
    capturedSet.delete(midSq);
  }

  if (!extended && captures.length > 0) {
    const endSq = path[path.length - 1];
    results.push({
      from: path[0],
      to: endSq,
      path,
      captures,
      capturedKings,
      promoted: shouldPromote(color, endSq),
      notation: formatMoveNotation(path, true),
    });
  }
}

function generateKingCaptures(
  board: BoardMap,
  startSq: number,
  color: PlayerColor,
  path: number[],
  captures: number[],
  capturedKings: number,
  capturedSet: Set<number>,
  results: DamasMove[]
): void {
  const { row, col } = squareToCoord(startSq);
  let extended = false;

  for (const [dr, dc] of ALL_DIAGS) {
    let r = row + dr;
    let c = col + dc;
    let jumpedSq: number | null = null;
    let jumpedIsKing = false;

    while (r >= 0 && r <= 7 && c >= 0 && c <= 7) {
      const sq = coordToSquare(r, c);
      if (sq === null) break;

      const occupant = sq === path[0] ? undefined : board[sq];

      if (jumpedSq === null) {
        if (capturedSet.has(sq)) {
          break;
        }
        if (occupant !== undefined) {
          if (pieceOwner(occupant) === color) {
            break;
          }
          jumpedSq = sq;
          jumpedIsKing = isKing(occupant);
        }
      } else {
        if (capturedSet.has(sq) || occupant !== undefined) {
          break;
        }
        extended = true;
        capturedSet.add(jumpedSq);
        generateKingCaptures(
          board,
          sq,
          color,
          [...path, sq],
          [...captures, jumpedSq],
          capturedKings + (jumpedIsKing ? 1 : 0),
          capturedSet,
          results
        );
        capturedSet.delete(jumpedSq);
      }

      r += dr;
      c += dc;
    }
  }

  if (!extended && captures.length > 0) {
    const endSq = path[path.length - 1];
    results.push({
      from: path[0],
      to: endSq,
      path,
      captures,
      capturedKings,
      promoted: false,
      notation: formatMoveNotation(path, true),
    });
  }
}

export function getLegalMoves(board: BoardMap, turn: PlayerColor): DamasMove[] {
  if (!board || typeof board !== 'object') return [];
  const captureMoves: DamasMove[] = [];
  const quietMoves: DamasMove[] = [];

  for (const sq of ALL_SQUARES) {
    const piece = board[sq];
    if (!piece || pieceOwner(piece) !== turn) continue;

    if (isKing(piece)) {
      generateKingCaptures(board, sq, turn, [sq], [], 0, new Set<number>(), captureMoves);
    } else {
      generateManCaptures(board, sq, turn, [sq], [], 0, new Set<number>(), captureMoves);
    }
  }

  if (captureMoves.length > 0) {
    let maxCap = 0;
    for (const m of captureMoves) {
      if (m.captures.length > maxCap) maxCap = m.captures.length;
    }
    const maxCapMoves = captureMoves.filter((m) => m.captures.length === maxCap);

    const seen = new Set<string>();
    return maxCapMoves.filter((m) => {
      const key = m.path.join(',');
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  for (const sq of ALL_SQUARES) {
    const piece = board[sq];
    if (!piece || pieceOwner(piece) !== turn) continue;
    const { row, col } = squareToCoord(sq);

    if (isKing(piece)) {
      for (const [dr, dc] of ALL_DIAGS) {
        let r = row + dr;
        let c = col + dc;
        while (r >= 0 && r <= 7 && c >= 0 && c <= 7) {
          const dest = coordToSquare(r, c);
          if (dest === null || board[dest] !== undefined) break;
          quietMoves.push({
            from: sq,
            to: dest,
            path: [sq, dest],
            captures: [],
            capturedKings: 0,
            promoted: false,
            notation: formatMoveNotation([sq, dest], false),
          });
          r += dr;
          c += dc;
        }
      }
    } else {
      for (const [dr, dc] of forwardDirs(turn)) {
        const dest = coordToSquare(row + dr, col + dc);
        if (dest === null || board[dest] !== undefined) continue;
        quietMoves.push({
          from: sq,
          to: dest,
          path: [sq, dest],
          captures: [],
          capturedKings: 0,
          promoted: shouldPromote(turn, dest),
          notation: formatMoveNotation([sq, dest], false),
        });
      }
    }
  }

  return quietMoves;
}

export function applyMove(board: BoardMap, move: DamasMove): BoardMap {
  const next = cloneBoard(board);
  if (!move || typeof move.from !== 'number' || typeof move.to !== 'number') return next;
  const piece = next[move.from];
  if (!piece) return next;

  delete next[move.from];
  if (Array.isArray(move.captures)) {
    for (const capSq of move.captures) {
      delete next[capSq];
    }
  }

  const owner = pieceOwner(piece);
  const promoted = !isKing(piece) && (Boolean(move.promoted) || shouldPromote(owner, move.to));
  next[move.to] = promoted ? owner : piece;
  return next;
}

export function findMatchingLegalMove(
  board: BoardMap,
  turn: PlayerColor,
  candidate: number[] | { from: number; to: number; path?: number[] }
): DamasMove | null {
  const path = Array.isArray(candidate)
    ? candidate
    : Array.isArray(candidate?.path) && candidate.path.length >= 2
      ? candidate.path
      : candidate && typeof candidate.from === 'number' && typeof candidate.to === 'number'
        ? [candidate.from, candidate.to]
        : null;

  if (!path || path.length < 2) return null;
  const legal = getLegalMoves(board, turn);
  const key = path.join(',');
  const exact = legal.find((m) => m.path.join(',') === key);
  if (exact) return exact;
  if (path.length === 2) {
    const byEnds = legal.filter((m) => m.from === path[0] && m.to === path[1]);
    if (byEnds.length === 1) return byEnds[0];
  }
  return null;
}

export function evaluateWinner(
  board: BoardMap,
  nextTurn: PlayerColor
): PlayerColor | 'DRAW' | null {
  const nextMoves = getLegalMoves(board, nextTurn);
  if (nextMoves.length === 0) {
    return opponentOf(nextTurn);
  }
  return null;
}

export function countPieces(board: BoardMap): {
  whiteMen: number;
  whiteKings: number;
  blackMen: number;
  blackKings: number;
} {
  let whiteMen = 0;
  let whiteKings = 0;
  let blackMen = 0;
  let blackKings = 0;

  if (board && typeof board === 'object') {
    for (const sq of ALL_SQUARES) {
      const p = board[sq];
      if (p === 'w') whiteMen++;
      else if (p === 'W') whiteKings++;
      else if (p === 'b') blackMen++;
      else if (p === 'B') blackKings++;
    }
  }

  return { whiteMen, whiteKings, blackMen, blackKings };
}

export function validateGolpeJson(
  input: unknown
): { golpe: GolpeRecord | null; error: string | null } {
  if (!input || typeof input !== 'object') {
    return { golpe: null, error: 'JSON must be an object.' };
  }
  const obj = input as Record<string, unknown>;
  const name =
    typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : 'Custom Golpe';
  const description = typeof obj.description === 'string' ? obj.description.trim() : undefined;
  const turn: PlayerColor =
    obj.turn === 'N' ? 'B' : obj.turn === 'B' || obj.turn === 'W' ? obj.turn : 'W';
  const rawBoard = obj.board;

  if (!rawBoard || typeof rawBoard !== 'object' || Array.isArray(rawBoard)) {
    return {
      golpe: null,
      error: 'Missing valid "board" object mapping squares 1-32 to w/W/b/B.',
    };
  }

  const board: BoardMap = {};
  for (const [k, v] of Object.entries(rawBoard as Record<string, unknown>)) {
    const sq = Number.parseInt(k, 10);
    if (!Number.isInteger(sq) || sq < 1 || sq > 32) {
      return { golpe: null, error: `Invalid square key "${k}". Use numbers 1-32.` };
    }
    if (v !== 'w' && v !== 'W' && v !== 'b' && v !== 'B') {
      return {
        golpe: null,
        error: `Invalid piece "${String(v)}" at square ${sq}. Use w, W, b, or B.`,
      };
    }
    board[sq] = v;
  }

  const number =
    typeof obj.number === 'number' &&
    Number.isInteger(obj.number) &&
    obj.number >= 1 &&
    obj.number <= 100
      ? obj.number
      : undefined;
  const evaluation =
    typeof obj.evaluation === 'string' && obj.evaluation.trim()
      ? obj.evaluation.trim()
      : typeof obj.result === 'string' && obj.result.trim()
        ? obj.result.trim()
        : undefined;
  const side: PlayerColor | undefined =
    obj.side === 'W' || obj.side === 'B'
      ? obj.side
      : obj.side === 'N'
        ? 'B'
        : number !== undefined
          ? number <= 50
            ? 'W'
            : 'B'
          : undefined;

  const rawMoves = Array.isArray(obj.moves) ? obj.moves : [];
  const moves: string[] = [];
  for (const m of rawMoves) {
    if (typeof m !== 'string') {
      return {
        golpe: null,
        error:
          'Each entry in "moves" must be a notation string like "09-13", "22*13!", or "14x23".',
      };
    }
    moves.push(m.trim());
  }

  let simBoard = cloneBoard(board);
  let simTurn: PlayerColor = turn;
  for (let i = 0; i < moves.length; i++) {
    const parsed = parseBookMoveToken(moves[i]);
    if (!parsed) {
      return { golpe: null, error: `Cannot parse move #${i + 1}: "${moves[i]}".` };
    }
    const legal = getLegalMoves(simBoard, simTurn);
    let matched = legal.find((m) => m.path.join(',') === parsed.path.join(','));
    if (!matched && parsed.path.length === 2) {
      matched = legal.find((m) => m.from === parsed.path[0] && m.to === parsed.path[1]);
    }
    if (!matched) {
      return {
        golpe: null,
        error: `Illegal move #${i + 1} ("${moves[i]}") for ${simTurn}. Legal: ${legal
          .slice(0, 4)
          .map((m) => m.notation)
          .join(', ')}${legal.length > 4 ? '...' : ''}`,
      };
    }
    simBoard = applyMove(simBoard, matched);
    simTurn = opponentOf(simTurn);
  }

  const id =
    typeof obj.id === 'string' && obj.id.trim()
      ? obj.id.trim()
      : `golpe-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

  return {
    golpe: {
      id,
      number,
      side,
      name,
      description,
      evaluation,
      turn,
      board,
      moves,
      tags: Array.isArray(obj.tags)
        ? obj.tags.filter((t): t is string => typeof t === 'string')
        : undefined,
    },
    error: null,
  };
}

export function buildReplayHistory(
  initialBoard: BoardMap,
  initialTurn: PlayerColor,
  moves: string[]
): { records: MoveRecord[]; error: string | null } {
  const records: MoveRecord[] = [];
  let currentBoard = cloneBoard(initialBoard);
  let currentTurn = initialTurn;

  for (let i = 0; i < moves.length; i++) {
    const parsed = parseBookMoveToken(moves[i]);
    if (!parsed) {
      return { records, error: `Invalid notation at move ${i + 1}: ${moves[i]}` };
    }
    const legal = getLegalMoves(currentBoard, currentTurn);
    let matched = legal.find((m) => m.path.join(',') === parsed.path.join(','));
    if (!matched && parsed.path.length === 2) {
      matched = legal.find((m) => m.from === parsed.path[0] && m.to === parsed.path[1]);
    }
    if (!matched) {
      return {
        records,
        error: `Move ${i + 1} (${moves[i]}) is not legal in Damas Españolas.`,
      };
    }
    const boardAfter = applyMove(currentBoard, matched);
    records.push({
      ...matched,
      notation: formatMoveNotation(
        matched.path,
        matched.captures.length > 0,
        parsed.separator === 'x' ? 'x' : '*'
      ),
      annotations: parsed.annotations.length > 0 ? parsed.annotations : undefined,
      player: currentTurn,
      ply: i + 1,
      boardAfter,
    });
    currentBoard = boardAfter;
    currentTurn = opponentOf(currentTurn);
  }

  return { records, error: null };
}
