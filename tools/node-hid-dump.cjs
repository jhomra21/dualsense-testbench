/* Optional raw USB capture helper. Install node-hid separately; no native addon is required by the browser app. */
const HID = require('node-hid');
const devices = HID.devices().filter(d => d.vendorId === 0x054c && d.productId === 0x0ce6 && d.path);
if (!devices.length) {
  console.error('No DualSense USB device found. Connect by USB cable, not Bluetooth.');
  process.exitCode = 1;
} else {
  console.log(`Found ${devices.length} matching device(s). Capturing the first. Ctrl+C to stop.`);
  console.log('Raw capture only. Do not treat the provisional offsets as verified.');
  const device = new HID.HID(devices[0].path);
  device.on('data', data => {
    const bytes = Buffer.from(data);
    console.log(JSON.stringify({ length: bytes.length, reportId: bytes[0], hex: bytes.toString('hex') }));
  });
  device.on('error', error => {
    console.error(`HID capture error: ${error.message}`);
    process.exitCode = 1;
  });
  process.on('SIGINT', () => { device.close(); process.exit(0); });
}
