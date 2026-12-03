// Nonogram solver for make.fun's "Build the best nonogram solver, 2 December 2026" bounty.
// One program answers 10 instances (i001..i010) in a single run: it reads
// /input/<id>/puzzle.txt and writes /output/<id>/solution.txt for each.
// Pure Node stdlib, no dependencies, no clock, no randomness: every budget is
// counted in line solves, so two executions write the same bytes.
//
// Method: exact line solving by forward/backward DP over block placements,
// constraint propagation to a fixed point, full probing (try every unknown cell
// both ways; a value that contradicts is ruled out), and depth-first search
// branching on the first unknown cell of the most constrained line.
// Any grid satisfying every clue scores; a puzzle left unsolved is still
// answered with its best partial grid (unknown cells empty) in valid format.
//
// Usage (local): MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Work budgets, counted in line solves (deterministic, never the wall clock).
// The whole set shares one wall of 60 seconds; the budgets below keep a run
// far inside it on one CPU while giving every puzzle a real chance.
const TOTAL_BUDGET = 360000;
const SMALL_BUDGET = 60000; // area <= 900 (up to 30x30)
const MEDIUM_BUDGET = 140000; // area <= 2600 (up to ~50x50)
const LARGE_BUDGET = 50000; // bigger puzzles: search rarely finishes them

/** Parse puzzle.txt: "<width> <height>", then one clue line per row, then per column. */
function readPuzzle(text) {
  const lines = text.trimEnd().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const rows = [];
  const cols = [];
  for (let y = 0; y < height; y++) {
    const s = lines[1 + y].trim();
    rows.push(s === '0' ? [] : s.split(' ').map(Number));
  }
  for (let x = 0; x < width; x++) {
    const s = lines[1 + height + x].trim();
    cols.push(s === '0' ? [] : s.split(' ').map(Number));
  }
  return { width, height, rows, cols };
}

/**
 * Solve one line exactly: `line` holds UNKNOWN/FILLED/EMPTY cells, `clue` the
 * block lengths. Every placement of the blocks consistent with the known
 * cells is weighed; cells every placement agrees on are written into `out`.
 * Returns false when no placement fits (a contradiction).
 *
 * Forward table fwd[j][i]: blocks 0..j-1 fit in the prefix [0, i).
 * Backward table bwd[j][i]: blocks j..k-1 fit in the suffix [i, L).
 * A cell can be empty when some split (j blocks before it, the rest after)
 * fits; a cell is filled in every placement of some block covering it.
 */
function solveLine(line, clue, out) {
  const L = line.length;
  const k = clue.length;
  const pf = new Int32Array(L + 1);
  const pe = new Int32Array(L + 1);
  for (let i = 0; i < L; i++) {
    pf[i + 1] = pf[i] + (line[i] === FILLED ? 1 : 0);
    pe[i + 1] = pe[i] + (line[i] === EMPTY ? 1 : 0);
  }
  const noFilled = (a, b) => pf[b] - pf[a] === 0;
  const noEmpty = (a, b) => pe[b] - pe[a] === 0;
  const W1 = L + 1;
  const fwd = new Uint8Array((k + 1) * W1);
  for (let i = 0; i <= L; i++) fwd[i] = noFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * W1;
    const prev = (j - 1) * W1;
    for (let i = 1; i <= L; i++) {
      let ok = 0;
      if (fwd[base + i - 1] === 1 && line[i - 1] !== FILLED) ok = 1;
      else {
        const s = i - len;
        if (s >= 0 && noEmpty(s, i)) {
          if (j === 1) ok = fwd[s] === 1 ? 1 : 0;
          else if (s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1] === 1) ok = 1;
        }
      }
      fwd[base + i] = ok;
    }
  }
  if (fwd[k * W1 + L] !== 1) return false;
  const W2 = L + 1;
  const bwd = new Uint8Array((k + 1) * W2);
  for (let i = 0; i <= L; i++) bwd[k * W2 + i] = noFilled(i, L) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const base = j * W2;
    const next = (j + 1) * W2;
    for (let i = L - 1; i >= 0; i--) {
      let ok = 0;
      if (line[i] !== FILLED && bwd[base + i + 1] === 1) ok = 1;
      else {
        const e = i + len;
        if (e <= L && noEmpty(i, e)) {
          if (j === k - 1) ok = bwd[k * W2 + e] === 1 ? 1 : 0;
          else if (e < L && line[e] !== FILLED && bwd[next + e + 1] === 1) ok = 1;
        }
      }
      bwd[base + i] = ok;
    }
  }
  const canEmpty = new Uint8Array(L);
  for (let c = 0; c < L; c++) {
    if (line[c] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W1 + c] === 1 && bwd[j * W2 + c + 1] === 1) {
        canEmpty[c] = 1;
        break;
      }
    }
  }
  const fillMark = new Int32Array(L + 1);
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    for (let s = 0; s + len <= L; s++) {
      if (!noEmpty(s, s + len)) continue;
      const left = j === 0 ? fwd[s] === 1 : s >= 1 && line[s - 1] !== FILLED && fwd[j * W1 + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      const right = j === k - 1 ? bwd[k * W2 + e] === 1 : e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
      if (!right) continue;
      fillMark[s]++;
      fillMark[e]--;
    }
  }
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillMark[c];
    const canFill = run > 0;
    const canBeEmpty = canEmpty[c] === 1;
    if (!canFill && !canBeEmpty) return false;
    if (line[c] === FILLED) out[c] = FILLED;
    else if (line[c] === EMPTY) out[c] = EMPTY;
    else out[c] = canFill && canBeEmpty ? UNKNOWN : canFill ? FILLED : EMPTY;
  }
  return true;
}

/** The block lengths of one solved line. */
function lineClue(cells) {
  const out = [];
  let n = 0;
  for (const c of cells) {
    if (c === FILLED) n++;
    else if (n > 0) {
      out.push(n);
      n = 0;
    }
  }
  if (n > 0) out.push(n);
  return out;
}

/** Whether a complete grid satisfies every row and column clue. */
function verify(puzzle, grid) {
  const { width: W, height: H, rows, cols } = puzzle;
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  for (let y = 0; y < H; y++) {
    if (!same(lineClue(grid.subarray(y * W, (y + 1) * W)), rows[y])) return false;
  }
  for (let x = 0; x < W; x++) {
    const col = [];
    for (let y = 0; y < H; y++) col.push(grid[y * W + x]);
    if (!same(lineClue(col), cols[x])) return false;
  }
  return true;
}

function countUnknown(grid) {
  let n = 0;
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) n++;
  return n;
}

/**
 * Line solving to a fixed point on `grid` (changed in place). Only the lines
 * flagged in `rowDirty` / `colDirty` are solved, and a line that gains a cell
 * flags the crossing lines, so work follows the changes. `work` counts the
 * line solves spent and stops the loop at `budget` with status 'stuck'.
 * Returns 'solved' | 'stuck' | 'contradiction' | 'over'.
 */
function propagate(puzzle, grid, rowDirty, colDirty, budget, work) {
  const { width: W, height: H, rows, cols } = puzzle;
  const rowBuf = new Int8Array(W);
  const rowOut = new Int8Array(W);
  const colBuf = new Int8Array(H);
  const colOut = new Int8Array(H);
  for (let more = true; more; ) {
    more = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      let unknown = 0;
      for (let x = 0; x < W; x++) {
        rowBuf[x] = grid[y * W + x];
        if (rowBuf[x] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++work.n > budget) return 'over';
      if (!solveLine(rowBuf, rows[y], rowOut)) return 'contradiction';
      for (let x = 0; x < W; x++) {
        if (rowOut[x] !== rowBuf[x]) {
          grid[y * W + x] = rowOut[x];
          colDirty[x] = 1;
          more = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      let unknown = 0;
      for (let y = 0; y < H; y++) {
        colBuf[y] = grid[y * W + x];
        if (colBuf[y] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++work.n > budget) return 'over';
      if (!solveLine(colBuf, cols[x], colOut)) return 'contradiction';
      for (let y = 0; y < H; y++) {
        if (colOut[y] !== colBuf[y]) {
          grid[y * W + x] = colOut[y];
          rowDirty[y] = 1;
          more = true;
        }
      }
    }
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
  return verify(puzzle, grid) ? 'solved' : 'contradiction';
}

/** Fresh dirty flags: every line dirty. */
function allDirty(puzzle) {
  return {
    rows: new Uint8Array(puzzle.height).fill(1),
    cols: new Uint8Array(puzzle.width).fill(1),
  };
}

/**
 * Probing on `grid` (changed in place): propagate, then try every unknown
 * cell both ways on a copy. A value that contradicts is ruled out (the other
 * value is set, together with everything the surviving trial settled); cells
 * both trials agree on are set too. Repeats until a full pass moves nothing.
 * Returns the same status words as propagate.
 */
function probe(puzzle, grid, budget, work) {
  const { width: W, height: H } = puzzle;
  const d = allDirty(puzzle);
  let status = propagate(puzzle, grid, d.rows, d.cols, budget, work);
  if (status !== 'stuck' || work.n > budget) return status;
  for (let moved = true; moved; ) {
    moved = false;
    for (let cell = 0; cell < grid.length; cell++) {
      if (grid[cell] !== UNKNOWN) continue;
      if (work.n > budget) return 'over';
      const y = (cell / W) | 0;
      const x = cell % W;
      let solvedGrid = null;
      let contradictionCount = 0;
      let agreed = null;
      for (const value of [FILLED, EMPTY]) {
        const trial = grid.slice();
        trial[cell] = value;
        const dr = new Uint8Array(H);
        const dc = new Uint8Array(W);
        dr[y] = 1;
        dc[x] = 1;
        const s = propagate(puzzle, trial, dr, dc, budget, work);
        if (s === 'over') return 'over';
        if (s === 'solved') {
          solvedGrid = trial;
          break;
        }
        if (s === 'contradiction') {
          contradictionCount++;
          if (value === FILLED) agreed = 'empty';
          else agreed = 'filled';
        } else if (agreed === null) {
          agreed = trial;
        } else if (agreed !== 'empty' && agreed !== 'filled') {
          // Keep only the cells both surviving trials agree on.
          for (let i = 0; i < grid.length; i++) {
            if (agreed[i] !== UNKNOWN && agreed[i] !== trial[i]) agreed[i] = UNKNOWN;
          }
        }
      }
      if (solvedGrid) {
        grid.set(solvedGrid);
        return 'solved';
      }
      if (contradictionCount === 2) return 'contradiction';
      if (agreed === 'empty' || agreed === 'filled') {
        grid[cell] = agreed === 'empty' ? EMPTY : FILLED;
        const dr = new Uint8Array(H);
        const dc = new Uint8Array(W);
        dr[y] = 1;
        dc[x] = 1;
        status = propagate(puzzle, grid, dr, dc, budget, work);
        if (status !== 'stuck') return status;
        moved = true;
      } else if (agreed) {
        let changed = false;
        for (let i = 0; i < grid.length; i++) {
          if (grid[i] === UNKNOWN && agreed[i] !== UNKNOWN) {
            grid[i] = agreed[i];
            changed = true;
          }
        }
        if (changed) {
          const dd = allDirty(puzzle);
          status = propagate(puzzle, grid, dd.rows, dd.cols, budget, work);
          if (status !== 'stuck') return status;
          moved = true;
        }
      }
    }
  }
  return 'stuck';
}

/** The unknown cell to branch on: the first unknown cell of the line with the fewest unknown cells. */
function branchCell(puzzle, grid) {
  const { width: W, height: H } = puzzle;
  let best = -1;
  let bestCount = Infinity;
  for (let y = 0; y < H; y++) {
    let n = 0;
    let first = -1;
    for (let x = 0; x < W; x++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = first;
    }
  }
  for (let x = 0; x < W; x++) {
    let n = 0;
    let first = -1;
    for (let y = 0; y < H; y++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = first;
    }
  }
  return best;
}

/**
 * Depth-first search for one solution. Each node propagates; the root node
 * probes first (probing settles the small puzzles outright and shrinks the
 * rest). Branching tries FILLED before EMPTY. `budget` caps the line solves;
 * running out returns the best partial grid found, never nothing.
 */
function search(puzzle, budget) {
  const { width: W, height: H } = puzzle;
  const work = { n: 0 };
  const start = new Int8Array(W * H);
  let best = start;
  let bestUnknown = countUnknown(start);
  const over = { hit: false };
  const visit = (grid, probing) => {
    if (over.hit) return null;
    const g = grid.slice();
    const status = probing ? probe(puzzle, g, budget, work) : (() => {
      const d = allDirty(puzzle);
      return propagate(puzzle, g, d.rows, d.cols, budget, work);
    })();
    if (work.n > budget) {
      over.hit = true;
      return null;
    }
    if (status === 'contradiction' || status === 'over') {
      if (status === 'over') over.hit = true;
      return null;
    }
    if (status === 'solved') return g;
    const unknown = countUnknown(g);
    if (unknown < bestUnknown) {
      bestUnknown = unknown;
      best = g.slice();
    }
    const cell = branchCell(puzzle, g);
    if (cell < 0) return null;
    for (const value of [FILLED, EMPTY]) {
      const child = g.slice();
      child[cell] = value;
      const found = visit(child, false);
      if (found) return found;
      if (over.hit) return null;
    }
    return null;
  };
  const found = visit(start, true);
  return { grid: found ?? best, solved: found !== null, work: work.n, over: over.hit };
}

/** Render a grid as the checker's solution.txt: '#' filled, '.' otherwise. */
function gridText(puzzle, grid) {
  const { width: W, height: H } = puzzle;
  const lines = [];
  for (let y = 0; y < H; y++) {
    let row = '';
    for (let x = 0; x < W; x++) row += grid[y * W + x] === FILLED ? '#' : '.';
    lines.push(row);
  }
  return lines.join('\n') + '\n';
}

function budgetFor(puzzle) {
  const area = puzzle.width * puzzle.height;
  if (area <= 900) return SMALL_BUDGET;
  if (area <= 2600) return MEDIUM_BUDGET;
  return LARGE_BUDGET;
}

const ids = readdirSync(INPUT_DIR).sort();
const puzzles = ids.map((id) => ({
  id,
  puzzle: readPuzzle(readFileSync(join(INPUT_DIR, id, 'puzzle.txt'), 'utf8')),
}));
// Smallest first: the cheap, certain points are banked before the big
// puzzles spend the shared budget. Ties break by instance id, so the order
// is the same on every run.
puzzles.sort((a, b) => a.puzzle.width * a.puzzle.height - b.puzzle.width * b.puzzle.height || (a.id < b.id ? -1 : 1));

let spent = 0;
for (const { id, puzzle } of puzzles) {
  const share = Math.min(budgetFor(puzzle), Math.max(0, TOTAL_BUDGET - spent));
  const result = search(puzzle, share);
  spent += result.work;
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), gridText(puzzle, result.grid));
}
