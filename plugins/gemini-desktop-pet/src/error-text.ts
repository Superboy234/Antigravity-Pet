/** What to show for a failed call to the main process, without the wrapper Electron puts around its message. */
export function errorText(error:unknown):string{
 const message=(error as Error|undefined)?.message;
 return message?.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/,'')??'操作失敗';
}
