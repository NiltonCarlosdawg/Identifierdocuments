use std::io::Read;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

const MAX_EXTRACT_BYTES: usize = 52_428_800; // 50MB

pub fn extract_text_from_pdf(path: &Path) -> Result<String, String> {
    let meta = std::fs::metadata(path).map_err(|e| format!("Erro ao obter metadata do ficheiro: {e}"))?;
    if meta.len() as usize > MAX_EXTRACT_BYTES {
        return Err("PDF demasiado grande para extração de texto (máx. 50MB).".to_string());
    }
    let bytes = std::fs::read(path).map_err(|e| format!("Erro ao ler PDF: {e}"))?;
    let text = pdf_extract::extract_text_from_mem(&bytes)
        .map_err(|e| format!("Erro ao extrair texto do PDF: {e}"))?;
    Ok(text)
}

pub fn extract_text_from_txt(path: &Path) -> Result<String, String> {
    let meta = std::fs::metadata(path).map_err(|e| format!("Erro ao obter metadata do ficheiro: {e}"))?;
    if meta.len() as usize > MAX_EXTRACT_BYTES {
        return Err("Ficheiro demasiado grande para leitura (máx. 50MB).".to_string());
    }
    std::fs::read_to_string(path).map_err(|e| format!("Erro ao ler ficheiro: {e}"))
}

pub fn extract_text_from_docx(path: &Path) -> Result<String, String> {
    let meta = std::fs::metadata(path).map_err(|e| format!("Erro ao obter metadata do ficheiro: {e}"))?;
    if meta.len() as usize > MAX_EXTRACT_BYTES {
        return Err("DOCX demasiado grande para extração (máx. 50MB).".to_string());
    }
    let file = std::fs::File::open(path).map_err(|e| format!("Erro ao ler DOCX: {e}"))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("DOCX inválido: {e}"))?;
    let mut document = archive
        .by_name("word/document.xml")
        .map_err(|_| "DOCX sem word/document.xml.".to_string())?;
    let mut xml = String::new();
    document
        .read_to_string(&mut xml)
        .map_err(|e| format!("Erro ao ler document.xml: {e}"))?;
    Ok(docx_xml_to_text(&xml))
}

/// Texto de um Excel (.xlsx): as cadeias partilhadas (`xl/sharedStrings.xml`) e o texto
/// escrito directamente nas células das folhas. Os números não entram: o que interessa
/// (identificador, nomes, referências) é texto. Lê no máximo 50MB descomprimidos.
pub fn extract_text_from_xlsx(path: &Path) -> Result<String, String> {
    let meta = std::fs::metadata(path).map_err(|e| format!("Erro ao obter metadata do ficheiro: {e}"))?;
    if meta.len() as usize > MAX_EXTRACT_BYTES {
        return Err("Folha de cálculo demasiado grande para extração (máx. 50MB).".to_string());
    }
    let file = std::fs::File::open(path).map_err(|e| format!("Erro ao ler XLSX: {e}"))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("XLSX inválido: {e}"))?;
    let mut names: Vec<String> = archive
        .file_names()
        .filter(|n| *n == "xl/sharedStrings.xml" || (n.starts_with("xl/worksheets/") && n.ends_with(".xml")))
        .map(str::to_string)
        .collect();
    names.sort();
    let mut out = String::new();
    let mut budget = MAX_EXTRACT_BYTES as u64;
    for name in names {
        let Ok(entry) = archive.by_name(&name) else { continue };
        let mut xml = String::new();
        let read = entry.take(budget).read_to_string(&mut xml).map_err(|e| format!("Erro ao ler {name}: {e}"))?;
        budget = budget.saturating_sub(read as u64);
        for t in xlsx_text_runs(&xml) {
            out.push_str(&t);
            out.push('\n');
        }
        if budget == 0 { break; }
    }
    if out.is_empty() && !archive.file_names().any(|n| n.starts_with("xl/")) {
        return Err("XLSX sem folhas (xl/).".to_string());
    }
    Ok(out.trim_end().to_string())
}

/// Conteúdo de cada `<t>` / `<t xml:space="preserve">` (não confunde com `<tableParts>` etc.).
fn xlsx_text_runs(xml: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut pos = 0;
    while let Some(i) = xml[pos..].find("<t") {
        let start = pos + i + 2;
        let next = xml[start..].chars().next();
        if !matches!(next, Some('>') | Some(' ')) {
            pos = start;
            continue;
        }
        let Some(gt) = xml[start..].find('>') else { break };
        if xml[start..start + gt].ends_with('/') {
            pos = start + gt + 1;
            continue;
        }
        let content = start + gt + 1;
        let Some(end) = xml[content..].find("</t>") else { break };
        let text = decode_xml_entities(&xml[content..content + end]);
        if !text.trim().is_empty() {
            out.push(text);
        }
        pos = content + end + 4;
    }
    out
}

fn decode_xml_entities(s: &str) -> String {
    s.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
}

/// Extrai o texto visível de um `word/document.xml` (`<w:t>`), com quebra de
/// parágrafo em `</w:p>`.
fn docx_xml_to_text(xml: &str) -> String {
    let mut out = String::new();
    let mut pos = 0;
    while pos < xml.len() {
        let rest = &xml[pos..];
        let t_at = rest.find("<w:t");
        let p_at = rest.find("</w:p>");
        match (t_at, p_at) {
            (Some(t), Some(p)) if p < t => {
                out.push('\n');
                pos += p + 6;
            }
            (Some(t), _) => {
                let after_tag = t + 4;
                let slice = &rest[after_tag..];
                let Some(gt) = slice.find('>') else { break };
                if slice[..gt].ends_with('/') {
                    pos += after_tag + gt + 1;
                    continue;
                }
                let content_start = after_tag + gt + 1;
                let after_content = &rest[content_start..];
                let Some(end) = after_content.find("</w:t>") else { break };
                out.push_str(&decode_xml_entities(&after_content[..end]));
                pos += content_start + end + 6;
            }
            (None, Some(p)) => {
                out.push('\n');
                pos += p + 6;
            }
            (None, None) => break,
        }
    }
    out.split('\n')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

fn path_under_root(canonical: &Path, root: &Path) -> bool {
    match root.canonicalize() {
        Ok(r) => canonical.starts_with(&r),
        Err(_) => canonical.starts_with(root),
    }
}

fn assert_readable_user_file(app: &AppHandle, path: &Path) -> Result<PathBuf, String> {
    let canonical = path
        .canonicalize()
        .map_err(|_| "Caminho inválido ou ficheiro inexistente.".to_string())?;
    if !canonical.is_file() {
        return Err("O caminho não é um ficheiro.".to_string());
    }

    let mut roots: Vec<PathBuf> = Vec::new();
    if let Ok(p) = app.path().app_data_dir() {
        roots.push(p);
    }
    if let Ok(p) = app.path().document_dir() {
        roots.push(p);
    }
    if let Ok(p) = app.path().download_dir() {
        roots.push(p);
    }
    if let Ok(p) = app.path().home_dir() {
        roots.push(p);
    }
    roots.push(std::env::temp_dir());

    if roots.iter().any(|r| path_under_root(&canonical, r)) {
        return Ok(canonical);
    }
    Err("Leitura não permitida fora das pastas do utilizador / app DocID.".to_string())
}

fn extract_text_from_path(path: &Path) -> Result<String, String> {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_lowercase())
        .as_deref()
    {
        Some("pdf") => extract_text_from_pdf(path),
        Some("txt" | "md" | "csv") => extract_text_from_txt(path),
        Some("docx") => extract_text_from_docx(path),
        Some("xlsx" | "xlsm") => extract_text_from_xlsx(path),
        Some(other) => Err(format!("Formato não suportado: .{other}")),
        None => Err("Ficheiro sem extensão.".to_string()),
    }
}

#[tauri::command]
pub fn extract_text_command(app: AppHandle, path: String) -> Result<String, String> {
    let canonical = assert_readable_user_file(&app, Path::new(&path))?;
    extract_text_from_path(&canonical)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::io::Write;
    use uuid::Uuid;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    fn tmp_file(content: &str, extension: &str) -> (std::path::PathBuf, String) {
        let dir = std::env::temp_dir().join(format!("docid_test_{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join(format!("teste.{extension}"));
        fs::write(&path, content).unwrap();
        let path_str = path.to_string_lossy().to_string();
        (dir, path_str)
    }

    #[test]
    fn xlsx_extrai_cadeias_partilhadas_e_texto_das_celulas() {
        let dir = std::env::temp_dir().join(format!("docid_test_{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("mapa.xlsx");
        let file = fs::File::create(&path).unwrap();
        let mut zip = ZipWriter::new(file);
        let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        zip.start_file("xl/sharedStrings.xml", opts).unwrap();
        zip.write_all(br#"<sst><si><t>Refer&#234;ncia</t></si><si><t xml:space="preserve">DOC-FAT-2026-0001</t></si></sst>"#).unwrap();
        zip.start_file("xl/worksheets/sheet1.xml", opts).unwrap();
        zip.write_all(br#"<worksheet><sheetData><row><c t="inlineStr"><is><t>Pago &amp; arquivado</t></is></c><c><v>1500</v></c></row></sheetData><tableParts count="0"/></worksheet>"#).unwrap();
        zip.finish().unwrap();

        let text = extract_text_from_path(&path).unwrap();
        assert!(text.contains("DOC-FAT-2026-0001"));
        assert!(text.contains("Pago & arquivado"));
        assert!(!text.contains("1500"));
        fs::remove_dir_all(&dir).ok();
    }

    fn write_minimal_docx(path: &Path, inner_xml: &str) {
        let file = fs::File::create(path).unwrap();
        let mut zip = ZipWriter::new(file);
        let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        zip.start_file("[Content_Types].xml", opts).unwrap();
        zip.write_all(br#"<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>"#).unwrap();
        zip.start_file("word/document.xml", opts).unwrap();
        zip.write_all(inner_xml.as_bytes()).unwrap();
        zip.finish().unwrap();
    }

    #[test]
    fn extract_txt_returns_content() {
        let (_dir, path) = tmp_file("conteúdo de teste\nlinha 2", "txt");
        let result = extract_text_from_path(Path::new(&path));
        assert!(result.is_ok());
        assert_eq!(result.unwrap(), "conteúdo de teste\nlinha 2");
    }

    #[test]
    fn extract_md_returns_content() {
        let (_dir, path) = tmp_file("# Markdown\n**teste**", "md");
        let result = extract_text_from_path(Path::new(&path));
        assert!(result.is_ok());
        assert_eq!(result.unwrap(), "# Markdown\n**teste**");
    }

    #[test]
    fn extract_csv_returns_content() {
        let (_dir, path) = tmp_file("a,b,c\n1,2,3", "csv");
        let result = extract_text_from_path(Path::new(&path));
        assert!(result.is_ok());
        assert_eq!(result.unwrap(), "a,b,c\n1,2,3");
    }

    #[test]
    fn extract_nonexistent_file_returns_error() {
        let result = extract_text_from_path(Path::new("/tmp/docid_test_nonexistent_file_xyz.pdf"));
        assert!(result.is_err());
    }

    #[test]
    fn extract_unsupported_extension_returns_error() {
        let (_dir, path) = tmp_file("{}", "json");
        let result = extract_text_from_path(Path::new(&path));
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("Formato não suportado"));
    }

    #[test]
    fn extract_no_extension_returns_error() {
        let dir = std::env::temp_dir().join(format!("docid_test_{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("sem_extensao");
        fs::write(&path, "conteúdo").unwrap();
        let result = extract_text_from_path(&path);
        assert!(result.is_err());
        assert_eq!(result.unwrap_err(), "Ficheiro sem extensão.");
    }

    #[test]
    fn docx_xml_extracts_wt_and_paragraphs() {
        let xml = r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>VL-PROP-2026-0725-001</w:t></w:r></w:p><w:p><w:r><w:t xml:space="preserve">Contrato &amp; anexo</w:t></w:r></w:p></w:body></w:document>"#;
        let text = docx_xml_to_text(xml);
        assert!(text.contains("VL-PROP-2026-0725-001"));
        assert!(text.contains("Contrato & anexo"));
        assert!(text.contains('\n'));
    }

    #[test]
    fn extract_docx_returns_document_text() {
        let dir = std::env::temp_dir().join(format!("docid_test_{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("contrato.docx");
        write_minimal_docx(
            &path,
            r#"<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Identificador VL-FAT-2026-0813-002 no corpo</w:t></w:r></w:p></w:body></w:document>"#,
        );
        let result = extract_text_from_path(&path);
        assert!(result.is_ok(), "{result:?}");
        assert!(result.unwrap().contains("VL-FAT-2026-0813-002"));
        fs::remove_dir_all(&dir).ok();
    }
}
