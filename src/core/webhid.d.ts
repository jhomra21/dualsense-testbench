interface Navigator { hid: HID; }
interface HID extends EventTarget {
  requestDevice(options:{filters:{vendorId:number;productId:number}[]}):Promise<HIDDevice[]>;
}
interface HIDDevice extends EventTarget {
  productName:string;
  open():Promise<void>;
}
interface HIDInputReportEvent extends Event {
  data:DataView;
  reportId:number;
}
