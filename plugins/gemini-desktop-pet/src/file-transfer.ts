import type {FileTransferSource} from './bridge';
import type {TransferRoom} from './panel-logic';

/** `code` explains why files were refused, even when the event itself is left alone. */
export interface TransferPlan {intercept:boolean;slots:number;code?:string}

// Decides what a paste or drop with files does. An intercepted event never reaches
// the text field, so a paste is taken over only when it holds nothing but files and
// one of them can be attached. A dropped file must never open in the window.
export function transferPlan({source,hasText,slots:room}:{source:FileTransferSource;hasText:boolean;slots:TransferRoom}):TransferPlan{
 const {slots,code}=typeof room==='number'?{slots:room,code:undefined}:room;
 if(source==='paste'&&hasText)return {intercept:false,slots:0};
 return {intercept:source==='drop'||slots>0,slots,...(code?{code}:{})};
}
