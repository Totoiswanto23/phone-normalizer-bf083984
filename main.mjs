// Fastest Phone Normalizer: one E.164 answer (or INVALID) per input line.
//
// The grader places the single test file at /input/<id>.in and expects the
// answers at /output/<id>.out (grade-local --driver process hands those
// directories over as MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR instead).
// When there is no input file at all (local testing only), the program
// falls back to reading standard input and writing to standard output.
//
// The whole input is read in one pass over its bytes into one output
// buffer: no strings, no regular expressions, no per-line allocation.
// A small state machine walks each line:
//
//   state 0  the number part (digits, one +, noise)
//   state 1  the line is already INVALID; skip to its end
//   state 2  extension marker read, blanks before its digits
//   state 3  extension digits (1 to 6 of them)
//   state 4  blanks after the extension digits
//   state 5  matching an e-marker (ext, ext. or extension) letter by letter
//
// At each line end the collected digits are read by the seven steps:
// extension dropped, noise removed, one international prefix (+, 00 or
// 011, or ten digits read as a North American number), a calling code
// from the table below, one trunk 0 dropped where the table says so,
// then the national number's length and first digit checked (Italy
// keeps its 0, +1 must begin 2 to 9).

import { readdirSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";

// The 46 calling codes: code, trunk prefix 0 or none, and the lengths
// the national number may have. No code begins with another.
const CODES = [
  1, 20, 27, 30, 31, 32, 33, 34, 39, 40, 41, 44, 45, 46, 47, 48, 49,
  51, 52, 55, 56, 60, 61, 64, 65, 66, 81, 82, 84, 86, 90, 91, 92, 94,
  212, 234, 254, 351, 353, 380, 420, 852, 886, 966, 971, 972,
];
const TRUNK = [
  0, 1, 1, 0, 1, 1, 1, 0, 0, 1, 1, 1, 0, 1, 0, 0, 1,
  1, 0, 1, 0, 1, 1, 1, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1,
  1, 1, 1, 0, 1, 1, 0, 0, 1, 1, 1, 1,
];
const LENGTHS = [
  [10], [8, 9, 10], [9], [10], [9], [8, 9], [9], [9],
  [6, 7, 8, 9, 10, 11], [9], [9], [9, 10], [8], [7, 8, 9], [8], [9],
  [6, 7, 8, 9, 10, 11], [8, 9], [10], [10, 11], [9], [8, 9, 10], [9],
  [8, 9, 10], [8], [8, 9], [9, 10], [8, 9, 10], [9, 10], [10, 11],
  [10], [10], [9, 10], [9], [9], [8, 10], [9], [9], [7, 8, 9], [9],
  [9], [8], [8, 9], [9], [8, 9], [8, 9],
];

// Lookup by the first three digits of the remaining number (padded with
// zeros when fewer remain). Every completion of a code to three digits
// holds the same entry, which is safe because no code is a prefix of
// another. An entry packs: bits 0-1 the code's length, bit 2 the trunk
// flag, bit 3+L set for each allowed national length L, bit 15 for
// Italy (+39, whose national number may begin with 0). Zero: no code.
const TABLE = new Int32Array(1000);
for (let k = 0; k < CODES.length; k++) {
  const code = CODES[k];
  const codeLen = code < 10 ? 1 : code < 100 ? 2 : 3;
  const span = codeLen === 1 ? 100 : codeLen === 2 ? 10 : 1;
  let entry = codeLen | (TRUNK[k] << 2) | (code === 39 ? 32768 : 0);
  for (const len of LENGTHS[k]) entry |= 1 << (len + 3);
  for (let key = code * span; key < (code + 1) * span; key++) {
    TABLE[key] = entry;
  }
}

function solve(buf) {
  // A final line without its LF is still a line; give it one so the
  // loop below only ever finishes a line at an LF. (Graded inputs end
  // every line with LF or CR LF, so this copy normally never happens.)
  if (buf.length > 0 && buf[buf.length - 1] !== 10) {
    buf = Buffer.concat([buf, Buffer.from([10])]);
  }
  // Answers are usually shorter than the lines they answer, so the
  // output starts at the input's size and doubles if a run of empty
  // or blank lines (each answering "INVALID\n") ever outgrows it.
  let out = Buffer.allocUnsafe(buf.length + 16);
  let o = 0;

  const digits = new Uint8Array(32); // digit values of the number part
  let n = 0;        // how many digits the number part holds
  let plus = 0;     // a + has been seen in the number part
  let state = 0;    // the state machine above
  let extDigits = 0;
  let matched = 0;  // letters of "extension" matched so far (state 5)
  const EXTENSION = "extension";

  for (let i = 0; i < buf.length; i++) {
    const c = buf[i];

    // Digits are most of the input, so they are settled first.
    if (c >= 48 && c <= 57) {
      if (state === 0) {
        if (n < 32) digits[n] = c - 48;
        // 18 digits can never settle: the longest reading is an 011
        // prefix, a three-digit code, a trunk 0 and 11 national digits.
        if (++n > 17) state = 1;
      } else if (state === 2 || (state === 5 && matched === 3)) {
        state = 3;
        extDigits = 1;
      } else if (state === 3) {
        if (++extDigits > 6) state = 1;
      } else if (state !== 1) {
        state = 1;
      }
      continue;
    }

    if (c === 10) {
      // End of a line: settle it from the collected digits. An answer
      // is at most 15 bytes (+, a three-digit code, 11 national
      // digits, LF); make room for it first.
      if (o + 16 > out.length) {
        const grown = Buffer.allocUnsafe(out.length * 2 + 16);
        out.copy(grown, 0, 0, o);
        out = grown;
      }
      if (state === 1 || state === 2 || state === 5 || n === 0) {
        // INVALID: a bad character or tail, a marker with no digits,
        // an unfinished e-marker, or no digit at all.
        out[o++] = 73; out[o++] = 78; out[o++] = 86; out[o++] = 65;
        out[o++] = 76; out[o++] = 73; out[o++] = 68; out[o++] = 10;
      } else if (!plus && n === 10 && digits[0] >= 2) {
        // Ten digits with no prefix, the first 2 to 9: a North
        // American national number, done. (Ten digits beginning 0 or
        // 1 fall through to the general reading below.)
        out[o++] = 43; out[o++] = 49;
        for (let j = 0; j < 10; j++) out[o++] = digits[j] + 48;
        out[o++] = 10;
      } else {
        // The international prefix: + keeps every digit, 00 drops two,
        // 011 drops three, any other leading 0 is INVALID, and anything
        // else is read as a calling code and national part as written.
        let start = 0;
        let bad = 0;
        if (!plus && digits[0] === 0) {
          if (n >= 2 && digits[1] === 0) start = 2;
          else if (n >= 3 && digits[1] === 1 && digits[2] === 1) start = 3;
          else bad = 1;
        }
        const rest = n - start;
        let entry = 0;
        if (!bad && rest > 0) {
          const key = digits[start] * 100 +
            (rest > 1 ? digits[start + 1] * 10 : 0) +
            (rest > 2 ? digits[start + 2] : 0);
          entry = TABLE[key];
        }
        const codeLen = entry & 3;
        let natStart = start + codeLen;
        let natLen = n - natStart;
        // One trunk 0 is dropped where the table gives one.
        if ((entry & 4) !== 0 && natLen > 0 && digits[natStart] === 0) {
          natStart++;
          natLen--;
        }
        if (
          entry === 0 || codeLen > rest || natLen > 11 ||
          ((entry >> (natLen + 3)) & 1) === 0 ||
          (digits[natStart] === 0 && (entry & 32768) === 0) ||
          (codeLen === 1 && digits[natStart] < 2)
        ) {
          out[o++] = 73; out[o++] = 78; out[o++] = 86; out[o++] = 65;
          out[o++] = 76; out[o++] = 73; out[o++] = 68; out[o++] = 10;
        } else {
          out[o++] = 43; // +
          for (let j = start; j < start + codeLen; j++) {
            out[o++] = digits[j] + 48;
          }
          for (let j = natStart; j < n; j++) out[o++] = digits[j] + 48;
          out[o++] = 10;
        }
      }
      n = 0;
      plus = 0;
      state = 0;
      extDigits = 0;
      matched = 0;
      continue;
    }

    if (state === 1) continue; // already INVALID; skip to the line end

    if (c === 13) {
      // CR is only the first half of a CR LF line end. Before anything
      // else it is a character the number part may not hold.
      if (buf[i + 1] !== 10) state = 1;
      continue;
    }

    if (state === 0) {
      if (
        c === 32 || c === 9 || c === 45 || c === 46 ||
        c === 47 || c === 40 || c === 41
      ) {
        // Noise: space, tab, hyphen, dot, slash, round brackets.
      } else if (c === 43) {
        // One +, and no digit anywhere before it.
        if (plus || n > 0) state = 1;
        else plus = 1;
      } else if (c === 35 || (c | 32) === 120) {
        state = 2; // # or x: the extension marker is read
      } else if ((c | 32) === 101) {
        state = 5; // e: ext, ext. or extension, matched letter by letter
        matched = 1;
      } else {
        // Any other letter starts a tail that is no extension, and any
        // other character is one the number part may not hold.
        state = 1;
      }
    } else if (state === 5) {
      const lower = c | 32;
      if (matched === 3 && c === 46) {
        state = 2; // ext.
      } else if (matched === 3 && (c === 32 || c === 9)) {
        state = 2; // ext, then blanks before its digits
      } else if (lower === EXTENSION.charCodeAt(matched)) {
        if (++matched === 9) state = 2; // extension
      } else {
        state = 1;
      }
    } else if (state === 2) {
      if (c !== 32 && c !== 9) state = 1;
    } else if (state === 3) {
      if (c === 32 || c === 9) {
        state = 4;
      } else {
        state = 1;
      }
    } else { // state 4: blanks after the extension digits, then the end
      if (c !== 32 && c !== 9) state = 1;
    }
  }

  return out.subarray(0, o);
}

const inputDir = process.env.MAKEFUN_INPUT_DIR || "/input";
const outputDir = process.env.MAKEFUN_OUTPUT_DIR || "/output";

let inputName = null;
try {
  for (const name of readdirSync(inputDir)) {
    if (name.endsWith(".in")) {
      inputName = name;
      break;
    }
  }
} catch {
  inputName = null;
}

if (inputName !== null) {
  const data = readFileSync(inputDir + "/" + inputName);
  mkdirSync(outputDir, { recursive: true });
  writeFileSync(outputDir + "/" + inputName.slice(0, -3) + ".out", solve(data));
} else {
  // Local testing fallback only; the grader always provides /input.
  process.stdout.write(solve(readFileSync(0)));
}
