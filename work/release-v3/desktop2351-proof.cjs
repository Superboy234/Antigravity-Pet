'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {digest, noLinks, within} = require('./coordinator.cjs');

const root=path.resolve(__dirname,'../..');
const evidenceDir=path.join(root,'evidence/antigravity-bridge/0.3.33/desktop-2.35.1');
const nativeNames=['send','restart','create','create-restart','question','permission','permission-cleanup','permission-regression'];

function record(references,name){
 const ref=references?.[name];
 assert.ok(ref&&/^[a-f0-9]{64}$/.test(ref.sha256??''),'missing acceptance evidence: '+name);
 const file=within(path.resolve(root,ref.path),evidenceDir);
 noLinks(file);
 const bytes=fs.readFileSync(file);
 assert.equal(createHash('sha256').update(bytes).digest('hex'),ref.sha256,name);
 const data=JSON.parse(bytes);
 assert.equal(data.passed,true,name);
 return {data,sha256:ref.sha256};
}

function desktop2351Proof(plan,acceptance,bridge){
 const evidence=Object.fromEntries(nativeNames.map(name=>[name,record(acceptance.desktop2351,name)]));
 const {BRIDGE_VERSION,DESKTOP_2351_HASH}=require(path.join(bridge,'dist/version.js'));
 const {matchesNativeDesktop,nativeAdapterFingerprint,NATIVE_ADAPTER_VERSION}=require(path.join(bridge,'dist/companion-approval.js'));
 const {COMPANION_VERSION}=require(path.join(bridge,'dist/companion-contract.js'));
 const {COMMAND_PERMISSION_PROOF,PERSISTENT_COMMAND_PERMISSION_PROOF}=require(path.join(bridge,'dist/permissions.js'));
 const [{data:send},{data:restart},{data:create},{data:createRestart},{data:question},{data:permission}]=
  nativeNames.slice(0,6).map(name=>evidence[name]);
 const {desktop}=send;
 const adapterSha256=nativeAdapterFingerprint(bridge);
 assert.ok(matchesNativeDesktop(desktop));
 assert.equal(desktop.asar,DESKTOP_2351_HASH);
 for(const row of [send,restart,create,createRestart,question,permission]){
  assert.equal(row.packageHash,plan.packageHash);
  assert.deepEqual(row.desktop,desktop);
  assert.equal(row.adapterSha256,adapterSha256);
 }
 for(const row of [restart,create,createRestart,question]){
  assert.equal(row.qaProject,send.qaProject);
  assert.equal(row.qaCid,send.qaCid);
 }
 assert.equal(send.dispatches,2);
 assert.deepEqual(send.legacy.activityStates,['idle','working','idle']);
 assert.equal(send.legacy.foregroundUnchanged,true);
 assert.equal(send.legacy.receipt.cid,send.qaCid);
 assert.equal(send.legacy.receipt.status,'confirmed');
 assert.equal(send.companion.receipt.phase,'finished');
 assert.equal(send.companion.receipt.status,'confirmed');
 assert.equal(restart.dispatches,0);
 assert.equal(restart.sameOriginalReceipts,true);
 assert.notEqual(restart.processId,send.processId);
 assert.equal(create.dispatches,1);
 assert.equal(create.created.receipt.phase,'finished');
 assert.equal(create.created.receipt.status,'confirmed');
 assert.notEqual(create.created.cid,send.qaCid);
 assert.equal(createRestart.dispatches,0);
 assert.equal(createRestart.sameOriginalReceipt,true);
 assert.notEqual(createRestart.processId,create.processId);
 assert.deepEqual(createRestart.created,create.created);
 assert.equal(question.dispatches,1);
 assert.equal(question.answer.code,'same-step-confirmed');
 assert.equal(question.sameStepConfirmed,true);
 assert.equal(question.replyConfirmed,true);
 assert.equal(question.waitingCleared,true);

 assert.equal(permission.scope,'native-language-server-and-desktop-pet');
 assert.equal(permission.dispatchedPermissions,1);
 assert.equal(permission.navigations,0);
 assert.equal(permission.foregrounds,0);
 assert.equal(permission.modelDispatches,1);
 for(const check of ['commandMatchesFixture','exactRule','sameStep','globalScope','permissionCleared','savedRule','conversationSettingsRestored'])
  assert.equal(permission[check],true,check);
 assert.equal(permission.ui.clicked,true);
 assert.equal(permission.ui.caption,'已永久允許');
 assert.deepEqual(permission.ui.labels,['拒絕','僅允許這次','永遠允許']);
 const cleanup=evidence['permission-cleanup'].data;
 assert.equal(cleanup.removedTestGlobalRules,1);
 assert.equal(cleanup.projectSettingsRestored,true);
 assert.equal(cleanup.sidecarRemoved,true);
 const regression=evidence['permission-regression'].data;
 const cases=[['拒絕',undefined],['僅允許這次',undefined],['永遠允許','已永久允許'],
  ['永遠允許','核准結果待確認，請在 Antigravity 查看']];
 assert.deepEqual(regression.cases.map(row=>[row.decision,row.caption]),cases);
 for(const row of regression.cases){
  assert.equal(row.packageHash,plan.packageHash);
  assert.equal(row.desktopHash,desktop.asar);
  assert.equal(row.passed,true);
  assert.equal(row.decisions,1);
  assert.equal(row.navigations,0);
  assert.equal(row.foregrounds,0);
 }

 const proofHash=digest([evidence.permission.sha256,evidence['permission-regression'].sha256]);
 return {
  legacy:{apiVersion:1,bridgeVersion:BRIDGE_VERSION,appVersion:'2.35.1',appHash:desktop.asar,packageHash:plan.packageHash,
   capabilities:['chat.send','activity.read','question.answer',COMMAND_PERMISSION_PROOF,PERSISTENT_COMMAND_PERMISSION_PROOF],
   capabilityEvidence:{[COMMAND_PERMISSION_PROOF]:proofHash,[PERSISTENT_COMMAND_PERMISSION_PROOF]:proofHash}},
  companion:{schemaVersion:1,protocolVersion:COMPANION_VERSION,adapterVersion:NATIVE_ADAPTER_VERSION,
   bridgeVersion:BRIDGE_VERSION,adapterSha256,desktop,
   evidence:{history:evidence.send.sha256,events:evidence.send.sha256,sync:evidence.send.sha256,
    receipt:evidence.restart.sha256,send:evidence.send.sha256,create:evidence['create-restart'].sha256}},
 };
}

module.exports={desktop2351Proof};
