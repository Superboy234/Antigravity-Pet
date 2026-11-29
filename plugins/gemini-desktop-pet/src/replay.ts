import fs from 'node:fs';import {initial,apply,activities} from './core';
const file=process.argv[2];if(!file)throw Error('使用 npm run replay -- samples/events.jsonl');const state=initial();for(const line of fs.readFileSync(file,'utf8').split('\n').filter(Boolean))apply(state,JSON.parse(line));console.log(JSON.stringify(activities(state),null,2));
