/**
 * Long files of synchronous simulation tests (generator, solution guides) never give the event loop
 * a macrotask turn, so Vitest's worker RPC times out after 60 s ("Timeout calling onTaskUpdate")
 * even though every test passes. Yield once after each test.
 */
afterEach(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
