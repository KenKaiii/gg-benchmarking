import {BrowserWindow} from 'electrobun/main';
const port=Number(process.env.ENTRY_PORT);
if(!Number.isInteger(port)||!port)throw Error('Missing port');
new BrowserWindow({title:'Electrobun entry check',frame:{x:80,y:80,width:440,height:360},renderer:'native',sandbox:true,url:`http://127.0.0.1:${port}/`}).setAlwaysOnTop(true);
