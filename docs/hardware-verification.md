# Hardware verification log

Controller: DualSense (VID 0x054C, PID 0x0CE6) over USB on Windows 11. Windows reports HID input length 64, output length 48, feature length 64.

## Source check (2026-12-21)

Offsets in `src/protocol/constants.ts` were compared with the Linux kernel driver `drivers/hid/hid-playstation.c` (torvalds/linux master, last change to the file in commit `4dd10fbbeb9c`, 2026-11-06). The kernel structs exclude the report ID byte, so each kernel offset is +1 here.

| Field | Kernel struct position | Ours | Match |
|---|---|---|---|
| Sticks LX, LY, RX, RY | x, y, rx, ry (0-3) | 1-4 | yes |
| L2, R2 analog | z, rz (4-5) | 5-6 | yes |
| Sequence counter | seq_number (6) | 7 | yes |
| Buttons | buttons[0..2] (7-9) | 8-10 | yes, same bit masks (DS_BUTTONS0/1/2_*) |
| Gyro, accel | gyro[3] (15), accel[3] (21) | 16, 22 | yes |
| Sensor timestamp | sensor_timestamp (27) | 28 | yes |
| Touch points | points[2] (32, 36) | 33, 37 | yes |
| Status / battery | status[0] (52) | 53 | yes |
| Battery formula | min(nibble * 10 + 5, 100); high nibble 0 = discharging, 1 = charging, 2 = full | same | yes |
| Accel scale | DS_ACC_RES_PER_G 8192 | used for 1 g check | yes |
| Output flags, motors, mic LED | valid_flag0/1 (0-1), motor_right/left (2-3), mute_button_led (8) | 1-4, 9 | yes |
| Lightbar, player LEDs | valid_flag2 (38), lightbar_setup (41), player_leds (43), RGB (44-46) | 39, 42, 44, 45-47 | yes |
| Adaptive trigger bytes | not described by the kernel (inside reserved2) | 11, 22 | community source; modes 0x01, 0x02 and 0x06 confirmed on hardware (see below) |
| Audio: speaker/mic volume, path select, preamp | speaker_volume (5), mic_volume (6), audio_control (7), audio_control2 (37) | 6, 7, 8, 38 | yes; speaker path select confirmed on hardware (see below) |
| Audio jack and mic-mute status | status[1] bits 0-2 (input byte 53 without ID) | 54 | yes; not yet read from a real jack |

## Live readings (dualsense-cli, 2026-12-21)

- Report rate: 250 reports per second over USB; the sequence counter advanced by exactly 1 per report with no gaps over 60 s (15,000 reports).
- Controller at rest on a desk: sticks (124, 122) and (132, 119); triggers 0; accelerometer about (21, 8047, 637), about 0.98 g on one axis, consistent with the 8192-per-g scale; gyro within a few counts of 0.
- Battery: status nibble 1 with charge code 1, decoded as charging, 15%.
- Lightbar: `dualsense-cli lightbar 160 0 255` turned the light bar purple, confirmed by the person holding the controller.
- Rumble: `dualsense-cli rumble 255 255 --ms 2000` produced a 2-second vibration, felt and heard by the person holding the controller.
- Adaptive triggers (sent through `dualsense-cli bridge` as the 48-byte reports `buildOutputReport` produces, one effect at a time, each acknowledged by the write call), confirmed by the person holding the controller:
  - R2 continuous resistance (byte 11 = 0x01, start 0, force 255): R2 stiff along the whole pull while L2 stayed loose.
  - L2 section resistance (byte 22 = 0x02, start 70, end 140, force 255): L2 loose, then a firm wall partway in; R2 back to normal after its mode was set to off.
  - R2 vibration (byte 11 = 0x06, frequency 30, amplitude 255, start 40): R2 buzzed once pulled in; L2 back to normal.
  - All effects were then cleared with mode 0x00 on both triggers.
- Local helper (`dualsense-cli bridge`) with Zen 1.27.1b, a Firefox-based browser without WebHID: 250 reports per second with 0 sequence gaps, firmware feature report read (63 bytes, firmware 0x01090002, built Jun 16 2023). Through the page, the person holding the controller confirmed light bar colors changed and that touchpad, sticks, triggers and buttons all showed live.
- Audio loopback (Helium 159 over the local helper, output "Speakers (DualSense Wireless Controller)", input "Headset Microphone (DualSense Wireless Controller)", echo cancellation, noise suppression and auto gain off). Before playing, the page sent audio_control 0x30 (speaker), speaker volume 0x64, preamp 2 and mic volume 0x40, and the write was accepted. Sweep measured by the controller's own microphone:

  | Tone | Level dBFS | SNR dB | Status |
  |---|---|---|---|
  | 250 Hz | -8.7 | 19.8 | warn |
  | 500 Hz | -1.6 | 29.5 | pass |
  | 1 kHz | -1.3 | 25.8 | pass |
  | 2 kHz | -1.8 | 24.4 | pass |
  | 4 kHz | -1.4 | 17.1 | warn |

  An earlier run with no routing command sent measured -66 to -82 dBFS at every tone.
- Speaker path select, A/B with a 1 kHz test tone on the controller output and the mic meter (RMS medians): speaker route (0x30) raised the level from -34 to -2 dB and from -35 to -2 dB; headphone route (0x00) gave no rise both times (-35 to -35 and -34 to -35). So byte 8 switches the built-in speaker on hardware.
- Player LEDs and mic LED (sent through `dualsense-cli bridge` as one `buildOutputReport` output, acknowledged by the write call): player LED mask 0b10001 lit only the leftmost and rightmost of the five dots, and mic LED on lit the mute button orange, both confirmed by the person holding the controller. Mask 0b00100 with mic LED off then restored the middle dot. Pressing the physical mute button does not light the LED by itself on a PC; the host controls it.
- Microphone capture, light bar colors, the built-in speaker and rumble were also confirmed by the person holding the controller during the sessions above.
- Not yet verified on hardware: speaker volume steps, mic gain steps, and jack detection with headphones or a headset plugged in.
- Guided capture (63 s, every 2nd report logged): all 19 controls registered (Cross, Circle, Square, Triangle, d-pad up/down/left/right, L1, R1, L2, R2, L3, R3, Create, Options, PS, touchpad click, mic mute). Both sticks covered 0 to 255 on both axes. L2 and R2 analog covered 0 to 255 with 33 and 41 distinct values during slow pulls. Battery moved from 15% to 25% while charging.
