//! AppKit backing dimensions are already physical pixels; do not apply scale twice.
pub(super) fn drawable_size(width: f64, height: f64) -> Option<(i32, i32)> {
    if [width, height]
        .iter()
        .any(|v| !v.is_finite() || *v < 1.0 || *v > i32::MAX as f64)
    {
        return None;
    }
    Some((width.round() as i32, height.round() as i32))
}

/// Use the next 16-pixel boundary, strictly wider than the drawable. An equal
/// backing width can reuse the corrupt presentation surface on replay.
/// Retain the actual drawable separately so every resize updates logical margins,
/// including resizes that stay within the same aligned backing width.
pub(super) fn render_size(size: (i32, i32), software: bool) -> Option<(i32, i32)> {
    if software {
        Some((size.0.checked_add(16)? & !15, size.1))
    } else {
        Some(size)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn software_backing_alignment_preserves_height_and_gpu_dimensions() {
        for (width, aligned) in [
            (1, 16),
            (16, 32),
            (1746, 1760),
            (1792, 1808),
            (1800, 1808),
            (1808, 1824),
            (1809, 1824),
        ] {
            assert_eq!(render_size((width, 1240), true), Some((aligned, 1240)));
            assert_eq!(render_size((width, 1240), false), Some((width, 1240)));
        }
        assert_eq!(render_size((i32::MAX, 1240), true), None);
    }
    #[test]
    fn backing_pixels_are_not_scaled_twice() {
        assert_eq!(drawable_size(2560.0, 1440.0), Some((2560, 1440)));
        assert_eq!(drawable_size(1280.4, 720.6), Some((1280, 721)));
    }
    #[test]
    fn unavailable_or_invalid_drawables_do_not_render() {
        for value in [
            0.0,
            -1.0,
            0.5,
            f64::NAN,
            f64::INFINITY,
            i32::MAX as f64 + 1.0,
        ] {
            assert_eq!(drawable_size(value, 720.0), None);
            assert_eq!(drawable_size(1280.0, value), None);
        }
    }
}
