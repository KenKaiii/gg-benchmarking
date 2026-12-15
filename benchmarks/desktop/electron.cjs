const {app,BrowserWindow}=require('electron');
const port=Number(process.env.ENTRY_PORT);
if(!Number.isInteger(port)||!port) throw Error('Missing port');
app.setPath('userData',process.env.ENTRY_DIR);
let win;
app.whenReady().then(()=>{
  win = new BrowserWindow({title:'Electron entry check',width:440,height:360,x:80,y:80,alwaysOnTop:true,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
  win.loadURL(`http://127.0.0.1:${port}/`);
});
app.on('window-all-closed',()=>app.quit());
