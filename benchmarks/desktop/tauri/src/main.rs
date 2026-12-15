fn main() {
    tauri::Builder::default().setup(|app| {
        let port = std::env::var("ENTRY_PORT")?.parse::<u16>()?;
        let address = format!("http://127.0.0.1:{port}/").parse()?;
        tauri::WebviewWindowBuilder::new(app,"entries",tauri::WebviewUrl::External(address))
            .title("Tauri entry check").inner_size(440., 360.).position(80.,80.).always_on_top(true).build()?;
        Ok(())
    }).run(tauri::generate_context!()).expect("run entry check");
}
