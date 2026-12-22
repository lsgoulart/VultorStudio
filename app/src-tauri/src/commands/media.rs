//! Imagens do projeto para a tela. Só sai o que é imagem e está registrado no projeto pedido.

use crate::core::Core;
use crate::error::{AppError, AppResult};
use crate::providers::comfy;
use crate::storage::blobs;

/// Bytes de uma imagem guardada. `max_side > 0` devolve uma miniatura PNG que cabe nesse lado.
pub fn image_bytes(core: &Core, project_id: &str, digest: &str, max_side: u32) -> AppResult<Vec<u8>> {
    super::check_id("Projeto", project_id)?;
    let size = blobs::require(&core.db, project_id, digest)?;
    if size > comfy::MAX_IMAGE_BYTES {
        return Err(AppError::new("not_image", "Este arquivo não é uma imagem que a tela possa mostrar."));
    }
    let bytes = blobs::read(&core.paths, &core.db, project_id, digest)?;
    // Modelos e laudos nunca vão para o webview: só o que decodifica como imagem.
    let info = comfy::validate_image(&bytes).map_err(|_| AppError::new("not_image", "Este arquivo não é uma imagem que a tela possa mostrar."))?;
    if max_side == 0 || (info.width <= max_side && info.height <= max_side) {
        return Ok(bytes);
    }
    let side = max_side.clamp(32, 4096);
    let image = image::load_from_memory(&bytes).map_err(|e| AppError::internal("miniatura", e))?;
    let small = image.resize(side, side, image::imageops::FilterType::Triangle);
    let mut out = std::io::Cursor::new(Vec::new());
    small.write_to(&mut out, image::ImageFormat::Png).map_err(|e| AppError::internal("miniatura", e))?;
    Ok(out.into_inner())
}
