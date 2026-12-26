import * as NodeDiagnosticsChannel from "node:diagnostics_channel";

export const PROCESS_START_TRACE = "t3.processStart";

const channel = NodeDiagnosticsChannel.tracingChannel(PROCESS_START_TRACE);

/**
 * Runs a synchronous process start that Node's `child_process.spawn` channel does not report, so
 * that the server's stall record counts it. Returns or throws as `start` does.
 */
export const traceProcessStart = <A>(start: () => A): A => channel.traceSync(start);
