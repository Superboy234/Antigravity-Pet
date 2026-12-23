import type {FileTransferSource} from './bridge';

export interface TransferPlan {intercept:boolean;slots:number}

// Decides what a paste or drop with files does. An intercepted event never reaches
// the text field, so a paste is taken over only when it holds nothing but files and
// one of them can be attached. A dropped file must never open in the window.
export function transferPlan({source,hasText,slots}:{source:FileTransferSource;hasText:boolean;slots:number}):TransferPlan{
 return source==='paste'&&(hasText||slots<=0)?{intercept:false,slots:0}:{intercept:true,slots};
}
