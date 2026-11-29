//! Ler um PDF escolhido pela pessoa, para o carimbar com o QR de autenticidade antes do envio
//! (o carimbo é feito no front-end com pdf-lib). Só aceita PDF e até 50 MB, o mesmo limite da API.
use std::fs;
use std::path::Path;

const MAX_BYTES: u64 = 50 * 1024 * 1024;

pub fn read_pdf(path: &str) -> Result<Vec<u8>, String> {
    let p = Path::new(path);
    let is_pdf = p
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("pdf"))
        .unwrap_or(false);
    if !is_pdf {
        return Err("Só é possível carimbar ficheiros PDF.".to_string());
    }
    let meta = fs::metadata(p).map_err(|_| "Ficheiro inexistente.".to_string())?;
    if !meta.is_file() {
        return Err("O caminho não é um ficheiro.".to_string());
    }
    if meta.len() > MAX_BYTES {
        return Err("Ficheiro demasiado grande (máximo 50 MB).".to_string());
    }
    let bytes = fs::read(p).map_err(|e| format!("Não foi possível ler o ficheiro: {e}"))?;
    if !bytes.starts_with(b"%PDF-") {
        return Err("O ficheiro não é um PDF válido.".to_string());
    }
    Ok(bytes)
}

#[tauri::command]
pub fn read_local_pdf(path: String) -> Result<tauri::ipc::Response, String> {
    // Response envia os bytes em binário (sem os converter num array JSON gigante).
    read_pdf(&path).map(tauri::ipc::Response::new)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn aceita_so_pdf_valido() {
        let dir = std::env::temp_dir().join(format!("docid-readpdf-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let pdf = dir.join("a.pdf");
        fs::File::create(&pdf).unwrap().write_all(b"%PDF-1.7\n...").unwrap();
        assert!(read_pdf(pdf.to_str().unwrap()).is_ok());

        let txt = dir.join("a.txt");
        fs::File::create(&txt).unwrap().write_all(b"%PDF-1.7").unwrap();
        assert!(read_pdf(txt.to_str().unwrap()).is_err()); // extensão errada

        let fake = dir.join("falso.pdf");
        fs::File::create(&fake).unwrap().write_all(b"nao e pdf").unwrap();
        assert!(read_pdf(fake.to_str().unwrap()).is_err()); // conteúdo não é PDF

        assert!(read_pdf(dir.join("nao-existe.pdf").to_str().unwrap()).is_err());
        let _ = fs::remove_dir_all(&dir);
    }
}
