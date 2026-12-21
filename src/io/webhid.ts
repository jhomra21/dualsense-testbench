import { FIRMWARE_FEATURE, HID_FILTERS } from '../protocol/constants';
import type { RawReport } from '../protocol/types';
import { deviceInfo, type DeviceInfo, type Transport } from './transport';

export function webHidAvailable(): boolean {
  return typeof navigator !== 'undefined' && !!navigator.hid;
}

/** Shows the browser chooser for both DualSense (0x0ce6) and DualSense Edge (0x0df2). */
export async function requestDualSense(): Promise<HIDDevice | null> {
  if (!navigator.hid) throw new Error('WebHID is unavailable. Use the local helper, or a Chromium browser on HTTPS or localhost.');
  const devices = await navigator.hid.requestDevice({ filters: HID_FILTERS });

  return devices[0] ?? null;
}

export class WebHidTransport implements Transport {
  readonly kind = 'webhid' as const;
  readonly device: DeviceInfo;
  private listener: ((event: HIDInputReportEvent) => void) | null = null;
  constructor(private readonly hid: HIDDevice) {
    this.device = deviceInfo(hid.vendorId, hid.productId, hid.productName);
  }
  async start(onReport: (report: RawReport) => void): Promise<void> {
    if (!this.hid.opened) await this.hid.open();
    this.listener = (event) => {
      onReport({ t: event.timeStamp, reportId: event.reportId, data: new Uint8Array(event.data.buffer.slice(event.data.byteOffset, event.data.byteOffset + event.data.byteLength)) });
    };

    this.hid.addEventListener('inputreport', this.listener);
  }
  async stop(): Promise<void> {
    if (this.listener) this.hid.removeEventListener('inputreport', this.listener);
    this.listener = null;

    if (this.hid.opened) await this.hid.close();
  }
  async sendOutput(report: Uint8Array): Promise<void> {
    await this.hid.sendReport(report[0]!, report.slice(1));
  }
  async readFirmware(): Promise<Uint8Array | null> {
    const view = await this.hid.receiveFeatureReport(FIRMWARE_FEATURE.reportId);

    return new Uint8Array(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength));
  }
}
