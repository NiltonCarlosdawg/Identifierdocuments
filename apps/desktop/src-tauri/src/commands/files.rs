//! Ler um ficheiro escolhido pela pessoa para o front-end: um PDF para o carimbar com o QR de
//! autenticidade (pdf-lib), ou um PDF/imagem digitalizado para o OCR (Tesseract). Só PDF, PNG e
//! JPEG (confirmados pelos primeiros bytes) e até 50 MB, o mesmo limite da API.
use std::fs;
use std::path::Path;

const MAX_BYTES: u64 = 50 * 1024 * 1024;

/// Extensão → primeiros bytes esperados.
fn magic_for(ext: &str) -> Option<&'static [u8]> {
    match ext.to_ascii_lowercase().as_str() {
        "pdf" => Some(b"%PDF-"),
        "png" => Some(b"\x89PNG\r\n\x1a\n"),
        "jpg" | "jpeg" => Some(b"\xff\xd8\xff"),
        _ => None,
    }
}

pub fn read_document(path: &str) -> Result<Vec<u8>, String> {
    let p = Path::new(path);
    let magic = p
        .extension()
        .and_then(|e| e.to_str())
        .and_then(magic_for)
        .ok_or_else(|| "Só é possível ler ficheiros PDF, PNG ou JPEG.".to_string())?;
    let meta = fs::metadata(p).map_err(|_| "Ficheiro inexistente.".to_string())?;
    if !meta.is_file() {
        return Err("O caminho não é um ficheiro.".to_string());
    }
    if meta.len() > MAX_BYTES {
        return Err("Ficheiro demasiado grande (máximo 50 MB).".to_string());
    }
    let bytes = fs::read(p).map_err(|e| format!("Não foi possível ler o ficheiro: {e}"))?;
    if !bytes.starts_with(magic) {
        return Err("O conteúdo do ficheiro não corresponde à extensão.".to_string());
    }
    Ok(bytes)
}

#[tauri::command]
pub fn read_local_document(path: String) -> Result<tauri::ipc::Response, String> {
    // Response envia os bytes em binário (sem os converter num array JSON gigante).
    read_document(&path).map(tauri::ipc::Response::new)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn aceita_so_pdf_e_imagens_validos() {
        let dir = std::env::temp_dir().join(format!("docid-readpdf-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let pdf = dir.join("a.pdf");
        fs::File::create(&pdf).unwrap().write_all(b"%PDF-1.7\n...").unwrap();
        assert!(read_document(pdf.to_str().unwrap()).is_ok());

        let png = dir.join("scan.PNG");
        fs::File::create(&png).unwrap().write_all(b"\x89PNG\r\n\x1a\n....").unwrap();
        assert!(read_document(png.to_str().unwrap()).is_ok());
        let jpg_falso = dir.join("foto.jpg");
        fs::File::create(&jpg_falso).unwrap().write_all(b"\x89PNG\r\n\x1a\n").unwrap();
        assert!(read_document(jpg_falso.to_str().unwrap()).is_err()); // PNG com extensão .jpg

        let txt = dir.join("a.txt");
        fs::File::create(&txt).unwrap().write_all(b"%PDF-1.7").unwrap();
        assert!(read_document(txt.to_str().unwrap()).is_err()); // extensão errada

        let fake = dir.join("falso.pdf");
        fs::File::create(&fake).unwrap().write_all(b"nao e pdf").unwrap();
        assert!(read_document(fake.to_str().unwrap()).is_err()); // conteúdo não é PDF

        assert!(read_document(dir.join("nao-existe.pdf").to_str().unwrap()).is_err());
        let _ = fs::remove_dir_all(&dir);
    }
}
