use super::{get_library_root, with_db, AppState};
use crate::db::paper_analysis::{self, PaperAnalysis, PaperAnalysisUpdate};
use crate::db::papers;
use std::path::{Path, PathBuf};
use tauri::State;

const SUPPORTED_IMAGE_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "webp"];

fn paper_directory(library_root: &Path, file_path: &str) -> Result<PathBuf, String> {
    let stem = Path::new(file_path)
        .file_stem()
        .and_then(|value| value.to_str())
        .ok_or_else(|| "Invalid paper file path.".to_string())?;
    Ok(library_root.join("papers").join(stem))
}

fn validated_image_extension(source: &Path) -> Result<String, String> {
    if !source.is_file() {
        return Err("Selected image does not exist.".to_string());
    }
    let extension = source
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())
        .ok_or_else(|| "The selected file has no image extension.".to_string())?;
    if !SUPPORTED_IMAGE_EXTENSIONS.contains(&extension.as_str()) {
        return Err("Only PNG, JPG, JPEG and WebP images are supported.".to_string());
    }
    Ok(extension)
}

fn install_model_figure(
    source: &Path,
    analysis_dir: &Path,
    extension: &str,
) -> Result<String, String> {
    std::fs::create_dir_all(analysis_dir).map_err(|error| error.to_string())?;

    // Copy first so a failed read never destroys the user's current model figure.
    let temporary = analysis_dir.join(format!(
        ".model_figure_upload_{}.{}",
        uuid::Uuid::new_v4(),
        extension
    ));
    std::fs::copy(source, &temporary).map_err(|error| error.to_string())?;

    for candidate_extension in SUPPORTED_IMAGE_EXTENSIONS {
        let candidate = analysis_dir.join(format!("model_figure.{candidate_extension}"));
        if candidate.exists() {
            if let Err(error) = std::fs::remove_file(candidate) {
                let _ = std::fs::remove_file(&temporary);
                return Err(error.to_string());
            }
        }
    }

    let file_name = format!("model_figure.{extension}");
    let destination = analysis_dir.join(&file_name);
    if let Err(error) = std::fs::rename(&temporary, &destination) {
        let _ = std::fs::remove_file(&temporary);
        return Err(error.to_string());
    }
    Ok(format!("analysis/{file_name}"))
}

#[tauri::command]
pub fn list_paper_analyses(
    state: State<'_, AppState>,
    paper_ids: Vec<i64>,
) -> Result<Vec<PaperAnalysis>, String> {
    with_db(&state, |conn| {
        paper_analysis::list_analyses(conn, &paper_ids)
    })
}

#[tauri::command]
pub fn update_paper_analysis(
    state: State<'_, AppState>,
    paper_id: i64,
    data: PaperAnalysisUpdate,
) -> Result<PaperAnalysis, String> {
    with_db(&state, |conn| {
        paper_analysis::update_analysis(conn, paper_id, &data)
    })
}

#[tauri::command]
pub fn set_paper_model_figure(
    state: State<'_, AppState>,
    paper_id: i64,
    source_path: String,
) -> Result<PaperAnalysis, String> {
    let source = PathBuf::from(source_path);
    let extension = validated_image_extension(&source)?;

    let library_root = get_library_root(&state)?;
    let paper = with_db(&state, |conn| papers::get_paper(conn, paper_id))?;
    let analysis_dir = paper_directory(&library_root, &paper.file_path)?.join("analysis");
    let relative_path = install_model_figure(&source, &analysis_dir, &extension)?;

    with_db(&state, |conn| {
        paper_analysis::set_model_figure_path(conn, paper_id, &relative_path)
    })
}

#[tauri::command]
pub fn remove_paper_model_figure(
    state: State<'_, AppState>,
    paper_id: i64,
) -> Result<PaperAnalysis, String> {
    let library_root = get_library_root(&state)?;
    let paper = with_db(&state, |conn| papers::get_paper(conn, paper_id))?;
    let analysis = with_db(&state, |conn| paper_analysis::get_analysis(conn, paper_id))?;

    if let Some(current) = analysis {
        if !current.model_figure_path.is_empty() {
            let image_path =
                paper_directory(&library_root, &paper.file_path)?.join(&current.model_figure_path);
            if image_path.exists() {
                std::fs::remove_file(image_path).map_err(|error| error.to_string())?;
            }
        }
    }

    with_db(&state, |conn| {
        paper_analysis::set_model_figure_path(conn, paper_id, "")
    })
}

#[tauri::command]
pub fn get_paper_model_figure_path(
    state: State<'_, AppState>,
    paper_id: i64,
) -> Result<Option<String>, String> {
    let library_root = get_library_root(&state)?;
    let paper = with_db(&state, |conn| papers::get_paper(conn, paper_id))?;
    let analysis = with_db(&state, |conn| paper_analysis::get_analysis(conn, paper_id))?;
    let Some(analysis) = analysis else {
        return Ok(None);
    };
    if analysis.model_figure_path.is_empty() {
        return Ok(None);
    }

    let image_path =
        paper_directory(&library_root, &paper.file_path)?.join(&analysis.model_figure_path);
    if !image_path.is_file() {
        return Ok(None);
    }
    Ok(Some(image_path.to_string_lossy().to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_and_replaces_model_figure_files() {
        let root =
            std::env::temp_dir().join(format!("paperark-analysis-test-{}", uuid::Uuid::new_v4()));
        let first = root.join("first.PNG");
        let second = root.join("second.jpg");
        let invalid = root.join("invalid.gif");
        let analysis_dir = root.join("paper").join("analysis");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(&first, b"first image").unwrap();
        std::fs::write(&second, b"second image").unwrap();
        std::fs::write(&invalid, b"invalid image").unwrap();

        let first_extension = validated_image_extension(&first).unwrap();
        assert_eq!(first_extension, "png");
        assert_eq!(
            install_model_figure(&first, &analysis_dir, &first_extension).unwrap(),
            "analysis/model_figure.png"
        );
        assert_eq!(
            std::fs::read(analysis_dir.join("model_figure.png")).unwrap(),
            b"first image"
        );

        let second_extension = validated_image_extension(&second).unwrap();
        install_model_figure(&second, &analysis_dir, &second_extension).unwrap();
        assert!(!analysis_dir.join("model_figure.png").exists());
        assert_eq!(
            std::fs::read(analysis_dir.join("model_figure.jpg")).unwrap(),
            b"second image"
        );
        assert!(validated_image_extension(&invalid).is_err());

        std::fs::remove_dir_all(root).unwrap();
    }
}
