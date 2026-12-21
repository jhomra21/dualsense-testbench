import { Context, Effect, Layer, Queue, Schema, Stream } from 'effect';
import type { AudioResult } from '../audio/analysis';
import { recordLoopbackSweep, type LoopbackRecording } from '../audio/devices';
import type { DiagnosticsResult, OutputAttempt } from '../diagnostics/diagnostics';
import type { CaptureFile } from '../io/capture';
import { framesToCapture } from '../io/capture';
import { buildReport, renderReportHtml } from '../io/report';
import type { Session } from '../io/session';
import type { RawReport, ParsedReport } from '../protocol/types';
import type { Transport } from '../io/transport';
import { initializeProtocolCore, protocolCoreStatus, type ProtocolCoreStatus } from '../protocol/core';
import { analyzeSweepPreferCore, runDiagnosticsPreferCore } from './engine';

export class BoundaryError extends Schema.TaggedError<BoundaryError>()('BoundaryError', {
  operation: Schema.String,
  cause: Schema.Defect(),
}) {}

export class ProtocolCore extends Context.Service<ProtocolCore, {
  readonly initialize: Effect.Effect<ProtocolCoreStatus>;
  readonly status: Effect.Effect<ProtocolCoreStatus>;
}>()('dualsense-testbench/ProtocolCore') {
  static readonly live = Layer.succeed(ProtocolCore, ProtocolCore.of({
    initialize: Effect.promise(() => initializeProtocolCore()),
    status: Effect.sync(() => protocolCoreStatus()),
  }));
}

const fromPromise = <A>(operation: string, run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (cause) => new BoundaryError({ operation, cause }) });

export class HidTransport extends Context.Service<HidTransport, {
  readonly start: (onReport: (report: RawReport) => void) => Effect.Effect<void, BoundaryError>;
  readonly stop: Effect.Effect<void, BoundaryError>;
  readonly send: (report: Uint8Array) => Effect.Effect<void, BoundaryError>;
  readonly firmware: Effect.Effect<Uint8Array | null, BoundaryError>;
  readonly reports: () => Stream.Stream<RawReport, BoundaryError>;
}>()('dualsense-testbench/HidTransport') {
  static layer(transport: Transport) {
    return Layer.succeed(HidTransport, HidTransport.of({
      start: (onReport) => fromPromise('start transport', () => transport.start(onReport)),
      stop: fromPromise('stop transport', () => transport.stop()),
      send: (report) => fromPromise('send output report', () => transport.sendOutput(report)),
      firmware: fromPromise('read firmware', () => transport.readFirmware()),
      reports: () => Stream.callback((queue) => Effect.acquireRelease(
        Effect.tryPromise({
          try: async () => transport.start((report) => { Queue.offerUnsafe(queue, report); }),
          catch: (cause) => new BoundaryError({ operation: 'start report stream', cause }),
        }),
        () => fromPromise('stop report stream', () => transport.stop()).pipe(Effect.catch(() => Effect.void)),
      )),
    }));
  }
}

export class AudioIO extends Context.Service<AudioIO, {
  readonly loopback: (inputId: string, outputId: string) => Effect.Effect<LoopbackRecording, BoundaryError>;
  readonly analyze: (recording: LoopbackRecording) => Effect.Effect<AudioResult>;
}>()('dualsense-testbench/AudioIO') {
  static readonly live = Layer.succeed(AudioIO, AudioIO.of({
    loopback: (inputId, outputId) => fromPromise('record audio loopback', () => recordLoopbackSweep(inputId, outputId)),
    analyze: (recording) => Effect.sync(() => analyzeSweepPreferCore(recording.samples, recording.sampleRate, 'device')),
  }));

  static fake(recording: LoopbackRecording) {
    return Layer.succeed(AudioIO, AudioIO.of({
      loopback: () => Effect.succeed(recording),
      analyze: (input) => Effect.sync(() => analyzeSweepPreferCore(input.samples, input.sampleRate, 'device')),
    }));
  }
}

export class TestRun extends Context.Service<TestRun, {
  readonly reports: (reports: ReadonlyArray<ParsedReport>) => Stream.Stream<ParsedReport>;
  readonly diagnostics: (input: {
    reports: ParsedReport[];
    frames: readonly RawReport[];
    rejected: { t: number; reason: string; message: string }[];
    outputs: OutputAttempt[];
    buttonsStartMs: number | null;
  }) => Effect.Effect<DiagnosticsResult>;
}>()('dualsense-testbench/TestRun') {
  static readonly layer = Layer.succeed(TestRun, TestRun.of({
    reports: (reports) => Stream.fromIterable(reports),
    diagnostics: (input) => Effect.sync(() => runDiagnosticsPreferCore(input)),
  }));
}

export class ReportExport extends Context.Service<ReportExport, {
  readonly json: (session: Session, diagnostics: DiagnosticsResult, audio: AudioResult | null, environment: string) => Effect.Effect<string>;
  readonly html: (session: Session, diagnostics: DiagnosticsResult, audio: AudioResult | null, environment: string) => Effect.Effect<string>;
  readonly capture: (session: Session) => Effect.Effect<CaptureFile>;
}>()('dualsense-testbench/ReportExport') {
  static readonly layer = Layer.succeed(ReportExport, ReportExport.of({
    json: (session, diagnostics, audio, environment) => Effect.sync(() => JSON.stringify(buildReport(session, diagnostics, audio, environment), null, 2)),
    html: (session, diagnostics, audio, environment) => Effect.sync(() => renderReportHtml(buildReport(session, diagnostics, audio, environment))),
    capture: (session) => Effect.sync(() => framesToCapture(session.frames, {
      name: session.meta.name || 'session',
      description: `Exported from a ${session.meta.source} session.`,
      synthetic: session.meta.synthetic,
      source: session.meta.source,
      device: session.meta.device ?? { vendorId: 0x054c, productId: 0x0ce6, productName: 'Unknown' },
      phases: { buttonsStartMs: session.buttonsStartMs },
      notes: [...session.markers],
    })),
  }));
}
