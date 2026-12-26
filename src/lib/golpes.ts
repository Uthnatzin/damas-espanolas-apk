import { createInitialBoard, type GolpeRecord } from './damas';

export const BUILTIN_GOLPES: GolpeRecord[] = [
  {
    id: 'apertura-01',
    number: 1,
    side: 'W',
    name: 'Ap. 1 · Salida Central',
    description: 'White (Blancas) opens downward from 21-32 toward 01-04 using * capture notation.',
    evaluation: 'B=N',
    turn: 'W',
    board: createInitialBoard(),
    moves: ['23-19', '10-14', '19*10', '05*14', '22-18! B=N'],
    tags: ['Apertura 1-50', 'White'],
  },
  {
    id: 'apertura-12',
    number: 12,
    side: 'W',
    name: 'Ap. 12 · Golpe Hacia Atrás',
    description: 'White man captures diagonally backward (13*22!) over the adjacent Black piece on 18.',
    evaluation: 'GB',
    turn: 'W',
    board: {
      13: 'w',
      18: 'b',
      29: 'w',
      4: 'b',
    },
    moves: ['13*22! +1 GB'],
    tags: ['Apertura 1-50', 'Backward Capture'],
  },
  {
    id: 'apertura-24',
    number: 24,
    side: 'W',
    name: 'Ap. 24 · Doble Salto a Dama',
    description: 'Mandatory majority double capture ending with White promotion on square 03.',
    evaluation: '+B',
    turn: 'W',
    board: {
      19: 'w',
      15: 'b',
      7: 'b',
      29: 'w',
      2: 'b',
    },
    moves: ['19*12*03!! +B'],
    tags: ['Apertura 1-50', 'Majority', 'Promotion'],
  },
  {
    id: 'apertura-42',
    number: 42,
    side: 'W',
    name: 'Ap. 42 · Barrido de Dama',
    description: 'Flying Dama sweeps two Black pieces across perpendicular diagonals (32*19*08** GB).',
    evaluation: 'GB',
    turn: 'W',
    board: {
      32: 'W',
      23: 'b',
      12: 'b',
      29: 'w',
      1: 'b',
    },
    moves: ['32*19*08** GB'],
    tags: ['Apertura 1-50', 'Dama'],
  },
  {
    id: 'apertura-51',
    number: 51,
    side: 'B',
    name: 'Ap. 51 · Ataque Negro Central',
    description: 'Black (Negras) attacks upward from 01-12 toward 29-32.',
    evaluation: '+N',
    turn: 'B',
    board: createInitialBoard(),
    moves: ['10-14', '23-19', '14*23', '28*19', '11-15!? +N'],
    tags: ['Apertura 51-100', 'Black'],
  },
  {
    id: 'apertura-74',
    number: 74,
    side: 'B',
    name: 'Ap. 74 · Contra-golpe de Retorno',
    description: 'Black captures diagonally backward (19*10) then chains forward (10*17) to sweep two White men.',
    evaluation: 'GN',
    turn: 'B',
    board: {
      19: 'b',
      14: 'w',
      13: 'w',
      4: 'b',
      30: 'w',
    },
    moves: ['19*10*17!! +2 GN'],
    tags: ['Apertura 51-100', 'Backward Capture'],
  },
];

const STORAGE_KEY = 'damas_espanolas_custom_golpes_v1';

export function loadSavedGolpes(): GolpeRecord[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveCustomGolpes(list: GolpeRecord[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    // Ignore quota errors
  }
}
