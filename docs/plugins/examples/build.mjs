// Build the reproducible, runnable ZIP examples with the project's installed npm dependencies.
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { zipSync } from 'fflate';
import sharp from 'sharp';

const path = name => new URL(name, import.meta.url);
const json = value => Buffer.from(JSON.stringify(value, null, 2) + '\n');
const read = async name => JSON.parse(await readFile(path(name + '.json'), 'utf8'));
const pack = async (name, m, files) => {
  m.assets = Object.keys(files);
  m.integrity = Object.fromEntries(Object.entries(files).map(([k,bytes]) =>
    [k,'sha256:' + createHash('sha256').update(bytes).digest('hex')]));
  await writeFile(path(name + '.json'), json(m));
  await writeFile(path(name + '.zip'), zipSync({ 'manifest.json': json(m), ...files }, { mtime:new Date(2000,0,1) }));
};

// A no-import Wasm worker increments one private counter on each delivery.
// The input is read-only to this example; bytes at 65536 are never overwritten by input.
// It is equivalent to the included worker.wat source.
const leb = n => n < 128 ? [n] : [(n % 128) + 128, ...leb(Math.floor(n/128))];
const section = (id,bytes) => [id,...leb(bytes.length),...bytes];
const name = n => [n.length,...Buffer.from(n)];
const response = Buffer.from('{"increment":"deliveries","message":"已完成一次调用"}');
const signed = n => n < 64 ? [n] : [(n % 128) + 128, ...signed(Math.floor(n/128))];
const instructions = [0,0x42,...signed(65536 * 2**32 + response.length),0x0b];
const worker = Buffer.from([
  0,97,115,109,1,0,0,0,
  ...section(1,[1,0x60,2,0x7f,0x7f,1,0x7e]), ...section(3,[1,0]), ...section(5,[1,0,2]),
  ...section(7,[2,...name('memory'),2,0,...name('handle'),0,0]),
  ...section(10,[1,...leb(instructions.length),...instructions]),
  ...section(11,[1,0,0x41,...signed(65536),0x0b,...leb(response.length),...response]),
]);
if (!WebAssembly.validate(worker)) throw new Error('Example worker did not validate');
const { instance } = await WebAssembly.instantiate(worker);
if (instance.exports.handle(0, 0) !== (65536n << 32n) + BigInt(response.length)) {
  throw new Error('Unexpected Wasm response pointer');
}
await pack('events',await read('events'),{'worker.wasm':worker});
const base=await read('announcement');
await pack('tools', {
  ...base, id:'example.tools', name:'后台计数工具',
  entry:{declarative:true,server:'worker.wasm'},
  permissions:['ui.admin','storage.read','storage.write'],
  contributes:[{point:'admin.menu',id:'menu',label:'计数工具',page:'tool'},
    {point:'admin.page',id:'tool',title:'运行一次并更新计数',view:'action'}],
  limits:{...base.limits,storageKiB:8},
}, {'worker.wasm':worker});

const pixels=[
  '.##.........##.',
  '.###.......###.',
  '.#p##.....##p#.',
  '.#pp#######pp#.',
  '.#ooooooooooo#.',
  '#ooooooooooooo#',
  '#ooo#ooooo#ooo#',
  '#ooo#ooooo#ooo#',
  '#oppowwwwwoppo#',
  '#oowwwpppwwwoo#',
  '.#owwww#wwwwo#.',
  '..##wwwwwwo##..',
  '....#######....',
];
const colors={'.':[0,0,0,0], '#':[59,40,48,255], o:[244,165,74,255], p:[232,112,129,255], w:[255,247,220,255]};
const cat=await sharp(Buffer.from(pixels.flatMap(line=>Array.from(line).flatMap(ch=>colors[ch]))),
  {raw:{width:15,height:13,channels:4}}).resize(120,104,{kernel:'nearest'}).png().toBuffer();
await pack('cat',{
  ...base,id:'example.cat',name:'小猫挂件',
  permissions:['ui.public','ui.admin','config.read','config.write'],
  settingsSchema:{corner:{type:'string',title:'角落（top-left、top-right、bottom-left 或 bottom-right）',default:'bottom-left',maxLength:12}},
  contributes:[
    {point:'site.overlay',id:'cat',asset:'cat.png',alt:'一只橘色小猫',placement:'bottom-left',bindings:{placement:'corner'},dismissible:true},
    {point:'site.effect',id:'sparkle',effect:'sparkle',on:'home'},
    {point:'admin.menu',id:'menu',label:'小猫位置',page:'options'},
    {point:'admin.page',id:'options',title:'小猫位置',view:'settings'},
  ]
},{'cat.png':cat});

await pack('frame',{
  ...base,id:'example.timer',name:'阅读计时器',
  permissions:['ui.public','ui.admin'],
  entry:{declarative:true,browser:'timer.html'},
  contributes:[{point:'site.frame',id:'timer',title:'阅读计时器',on:'post'},
    {point:'admin.menu',id:'menu',label:'计时器',page:'demo'},
    {point:'admin.page',id:'demo',title:'计时器演示',view:'frame'}]
},{'timer.html':await readFile(path('timer.html'))});
