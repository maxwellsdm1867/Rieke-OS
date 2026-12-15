# Epoch click diagnostic

Use this supplemental check for the time from a frame-aligned DOM click to the
first trace canvas stroke on the selected epoch. Every measured draw must take
**strictly less than 50 ms**. Check the individual rows in `browser.json`.
Setup, response headers, body consumption and the later observation of the
active row and stream are recorded separately. A stroke is a rendering event.
Physical input latency, compositor presentation and monitor scanout are outside
the measurement.

## Run locally

Use a clean checkout with the [benchmark environment](../../docs/dev/benchmarks.md),
installed desktop and workspace npm dependencies, Node 24, Playwright Chromium
and the Apple silicon macOS compiler tools. The Python interpreter must be the
dedicated benchmark interpreter. Never use an installed Disco interpreter.
Use only an explicitly authorized local H5 recording. Give each run a new
absolute output directory outside the checkout with an existing canonical parent.

```sh
"$BENCHMARK_PYTHON" -I -B benchmarks/epoch-click/run.py \
  --h5 "$RECORDING_H5" --samples 300000 --epochs 20000 --output "$OUT_MAIN"
"$BENCHMARK_PYTHON" -I -B benchmarks/epoch-click/run.py \
  --electron --h5 "$RECORDING_H5" --samples 600000 --epochs 20000 --output "$OUT_LONG"
```

The fixture uses the desktop dedicated-project heap policy and checks closure.
No sample is requested in advance to prime a cold click.

Use both lengths in each renderer for matched evidence. Run serially on a quiet
host. The default renderer is headless Chromium. `--electron` uses an isolated
development Electron window per surface, with the checkout's Electron binary.
The installed app, project, session and database are out of scope.

- Open just the named file read-only and check its file identity before and
  after. Select up to ten distinct finite 10 kHz mV responses of the requested
  length with the native packed f64/S10 gzip layout and 64-sample chunks. At
  least two are required. If exactly two exist, a third temporary Main row
  repeats the first payload under a new synthetic epoch identity for the
  neighbor warmup. The rapid pair always uses distinct payloads.
- Serve temporary H5 registrations with real SHA verification, a sealed metadata
  index, the compiled native helper and production Flask routes. SQL tables
  and metadata identities are synthetic. The React production build mounts
  the actual Inspector and incoming Workbench in the benchmark shell. A private
  copy of the entrypoint exposes the public epoch cache for reads and explicit
  invalidation. The loopback server requires a random header and sets a
  same-origin connection policy. The browser receives actual API replies.
- Each surface starts in a fresh renderer context. Main first clicks row 2
  without a preceding trace demand. It then checks a completed product preload
  of row 3, returns to row 2 on demand and verifies a cache-only revisit of
  row 3. With row 2 active again, it invalidates row 3 and demands a new
  display. A separate cursor input requests sample 123,456 and checks every
  value of the 20,000-sample raw tile, exact index, time and scientific readout.
  The receipt stores no sample value. Other eligible rows exercise neighbor
  reads and wraparound. Workbench checks fresh token-scoped display requests
  and verifies the final cursor tile against the same prepared context.
  RapidMain separately clicks the last two adjacent rows with streams, with
  less than 180 ms between starts and no speculative read. It verifies both
  results after both strokes. Timing includes only the click through stroke.
  Setup and preload waits remain visible in the receipts. OS caches are uncontrolled.
- The oracle checks exact epoch, source, stream, units, rate, sample count and
  selected row. Main preloads and revisits compare every cached sample and
  every transport window with the original f64 values. For uncached Main
  and Workbench displays the oracle independently reduces the full waveform
  and checks display indices, point bits and full statistics. A Main display
  requires the source hash in the request and no prepared context. Workbench
  requires the exact prepared token and scope.
  Each measured stroke must start after its own click and match all expected
  canvas coordinates. A retained canvas alone cannot satisfy the check.
- HTTP errors, missing or failed preloads, invalid identities, missing native
  admission, incomplete closure and timing misses fail the run. Preserve both
  `receipt.json` and `browser.json` including failures. A setup failure can
  precede browser startup. Inspect `stage` and cleanup fields. A reported
  unclosed Electron profile requires an ownership check before disposal.
  Raw arrays, temporary H5 copies, the helper and browser builds remain in
  private scratch space and are removed on orderly completion.

This diagnostic leaves the registered fifteen-action benchmark unchanged. It
cannot establish full application navigation, native MySQL behavior, cold disk
performance, packaged release readiness or an all-recordings latency guarantee.

## Focused controls

```sh
node --test benchmarks/epoch-click/oracle.test.mjs
"$BENCHMARK_PYTHON" -I -B benchmarks/epoch-click/test_fixture_data.py
```

These controls use synthetic values and an isolated temporary file only. They
do not launch a browser or open a recording.
