import test from 'node:test';
import assert from 'node:assert/strict';
import {DraftBook} from '../companion-view';

function setup(t:any){
 t.mock.timers.enable({apis:['setTimeout','Date'],now:0});
 const saves:string[][]=[];
 return {saves,book:new DraftBook((id,text)=>saves.push([id,text])),tick:(ms:number)=>t.mock.timers.tick(ms)};
}

test('companion typing is saved after a pause and at least once a second',t=>{
 const {book,saves,tick}=setup(t);
 for(let i=1;i<=20;i++){book.edit('a','x'.repeat(i));tick(100);}
 tick(300);
 assert.ok(saves.length<=3,`${saves.length} saves`);
 assert.deepEqual(saves.at(-1),['a','x'.repeat(20)]);
 tick(5000);
 assert.ok(saves.length<=3);
});

test('a flush saves the latest text once, including unfinished composition',t=>{
 const {book,saves,tick}=setup(t);
 book.compose(true);book.edit('a','ㄋ');tick(5000);
 assert.deepEqual(saves,[]);
 book.flush();book.flush();
 assert.deepEqual(saves,[['a','ㄋ']]);
 book.edit('a','你');book.compose(false);tick(300);
 assert.deepEqual(saves.at(-1),['a','你']);
 book.edit('a','你好');book.edit('b','另一段');
 assert.deepEqual(saves.at(-1),['a','你好']);
});

test('a remounted composer keeps text newer than the last broadcast',t=>{
 const {book}=setup(t);
 assert.equal(book.open('a','舊',false),'舊');
 book.edit('a','舊的加新的');book.flush();
 assert.equal(book.open('a','舊',false),'舊的加新的');
});

test('sending cancels the waiting save and a receipt clears only the submitted text',t=>{
 const {book,saves,tick}=setup(t);
 book.edit('a','送出');
 const done=book.submit('a','送出');
 tick(2000);
 assert.deepEqual(saves,[]);
 // The snapshot before the pending broadcast must not look like a confirmation.
 assert.equal(book.open('a','',false),'送出');
 assert.equal(book.open('a','送出',true),'送出');
 book.edit('a','送出了');book.edit('a','送出');
 assert.equal(book.settle('a','',false),'送出');
 tick(2000);
 assert.deepEqual(saves,[],'the confirmed text was written back');
 assert.equal(book.open('a','',false),'');
 done(true);

 book.submit('a','第二則')(true);
 book.edit('a','第二則之後');
 assert.equal(book.settle('a','',false),undefined);
 assert.equal(book.open('a','',false),'第二則之後');
});

test('failed and rejected sends keep the draft',t=>{
 const {book}=setup(t);
 book.submit('a','草稿')(false);
 assert.equal(book.open('a','',false),'草稿');
 book.submit('a','草稿')(true);
 assert.equal(book.settle('a','草稿',false),undefined);
 assert.equal(book.open('a','',false),'草稿');
});

test('a pending draft from before the window opened clears when confirmed',t=>{
 const {book}=setup(t);
 assert.equal(book.open('a','先前',true),'先前');
 assert.equal(book.settle('a','',false),'先前');
});

test('a removed chat is never saved again',t=>{
 const {book,saves,tick}=setup(t);
 book.edit('a','一');book.retain(['b']);book.flush();tick(2000);
 assert.deepEqual(saves,[]);
 assert.equal(book.open('a','',false),'');
});
