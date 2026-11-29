import os from 'node:os';import path from 'node:path';import {createHash} from 'node:crypto';
export function bridgeData(){return process.env.AGY_BRIDGE_DATA||path.join(os.homedir(),'.gemini/antigravity/sidecar_data/antigravity-bridge/bridge/data');}
export function pipeAddress(){const identity=process.env.AGY_BRIDGE_PIPE_SCOPE||os.userInfo().username+'@'+os.homedir();const tag=createHash('sha256').update(identity).digest('hex').slice(0,24);return process.platform==='win32'?'\\\\.\\pipe\\antigravity-bridge-v1-'+tag:path.join(os.tmpdir(),'antigravity-bridge-v1-'+tag+'.sock');}
