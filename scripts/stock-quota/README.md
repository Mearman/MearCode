# Checking quota compatibility

Run `scripts/stock-quota/run.sh` from an installed workspace with Go, Node, Python 3 and Git available. The script fetches three public test fixtures by commit. To reuse clean checkouts, pass four paths in order. They are this application, the proxy under test, stock t3code and stock CLIProxyAPI. The two stock commits must match the pins in the script. The script prints all four revisions before testing.

The management test runs the stock proxy on loopback and directs its two vendor requests to a local fixture. The Go overlays only add tests. No provider account or management credential is needed. The HTTP quota test sends the same gateway response through both clients' schemas. Both gateway builds exercise their header builders and model prefixes.

Run `vp run check:changed` separately. Its concurrency flag controls parallel steps, so even at concurrency one a single Vitest step can run browser and server tests together. If a step times out, keep its result inconclusive and repeat it on a host with capacity. Use the full output when diagnosing lint or type errors because compact output can omit independent failures. A passing compatibility run covers the wire contracts and does not clear failures in the wider check.
