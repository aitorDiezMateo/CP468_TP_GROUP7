// Minimal CSV reading/writing (RFC 4180 quoting) shared by the benchmark and report tools.

/** Quotes a value when it contains a comma, quote or newline. */
function csvField(value) {
  const v = String(value ?? '');
  return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
}

/** One CSV line for `row`, with the columns in `header` order. */
const csvLine = (header, row) => header.map(h => csvField(row[h])).join(',');

/** Parses CSV text into an array of records (arrays of strings), header included. */
function parseCsvRecords(text) {
  const records = [];
  let field = '', record = [], quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { record.push(field); field = ''; }
    else if (c === '\n') { record.push(field); records.push(record); record = []; field = ''; }
    else if (c !== '\r') field += c;
  }
  return records;
}

/** Parses CSV text into objects keyed by the header row (all values stay strings). */
function parseCsv(text) {
  const [header, ...body] = parseCsvRecords(text);
  return body.filter(r => r.length === header.length).map(r => Object.fromEntries(header.map((h, i) => [h, r[i]])));
}

module.exports = { csvField, csvLine, parseCsv, parseCsvRecords };
