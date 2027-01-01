package dev.livingbot.companion.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.unit.dp

@Composable
fun ChevronLeftIcon(color: Color = Ink, size: Int = 22) {
    Canvas(Modifier.size(size.dp)) {
        val w = this.size.width
        val h = this.size.height
        val path = Path().apply {
            moveTo(w * 0.62f, h * 0.20f)
            lineTo(w * 0.30f, h * 0.50f)
            lineTo(w * 0.62f, h * 0.80f)
        }
        drawPath(
            path,
            color,
            style = Stroke(width = 2.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round),
        )
    }
}

@Composable
fun PlusIcon(color: Color = Ink2, size: Int = 18) {
    Canvas(Modifier.size(size.dp)) {
        val w = this.size.width
        val h = this.size.height
        val stroke = 1.8.dp.toPx()
        drawLine(color, Offset(w * 0.5f, h * 0.14f), Offset(w * 0.5f, h * 0.86f), stroke, StrokeCap.Round)
        drawLine(color, Offset(w * 0.14f, h * 0.5f), Offset(w * 0.86f, h * 0.5f), stroke, StrokeCap.Round)
    }
}

@Composable
fun SendUpIcon(color: Color = Color.White, size: Int = 16) {
    Canvas(Modifier.size(size.dp)) {
        val w = this.size.width
        val h = this.size.height
        val stroke = 2.dp.toPx()
        drawLine(color, Offset(w * 0.5f, h * 0.86f), Offset(w * 0.5f, h * 0.14f), stroke, StrokeCap.Round)
        drawLine(color, Offset(w * 0.18f, h * 0.46f), Offset(w * 0.5f, h * 0.14f), stroke, StrokeCap.Round)
        drawLine(color, Offset(w * 0.82f, h * 0.46f), Offset(w * 0.5f, h * 0.14f), stroke, StrokeCap.Round)
    }
}

@Composable
fun ChatTabIcon(color: Color, size: Int = 22) {
    Canvas(Modifier.size(size.dp)) {
        val w = this.size.width
        val h = this.size.height
        val stroke = Stroke(width = 1.7.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
        val path = Path().apply {
            moveTo(w * 0.16f, h * 0.20f)
            lineTo(w * 0.84f, h * 0.20f)
            quadraticTo(w * 0.92f, h * 0.20f, w * 0.92f, h * 0.28f)
            lineTo(w * 0.92f, h * 0.60f)
            quadraticTo(w * 0.92f, h * 0.68f, w * 0.84f, h * 0.68f)
            lineTo(w * 0.44f, h * 0.68f)
            lineTo(w * 0.24f, h * 0.86f)
            lineTo(w * 0.24f, h * 0.68f)
            lineTo(w * 0.16f, h * 0.68f)
            quadraticTo(w * 0.08f, h * 0.68f, w * 0.08f, h * 0.60f)
            lineTo(w * 0.08f, h * 0.28f)
            quadraticTo(w * 0.08f, h * 0.20f, w * 0.16f, h * 0.20f)
            close()
        }
        drawPath(path, color, style = stroke)
    }
}

@Composable
fun TaskTabIcon(color: Color, size: Int = 22) {
    Canvas(Modifier.size(size.dp)) {
        val w = this.size.width
        val h = this.size.height
        val stroke = Stroke(width = 1.7.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
        drawRoundRect(
            color = color,
            topLeft = Offset(w * 0.16f, h * 0.16f),
            size = Size(w * 0.68f, h * 0.68f),
            cornerRadius = CornerRadius(3.2.dp.toPx(), 3.2.dp.toPx()),
            style = stroke,
        )
        drawLine(color, Offset(w * 0.32f, h * 0.40f), Offset(w * 0.68f, h * 0.40f), 1.7.dp.toPx(), StrokeCap.Round)
        drawLine(color, Offset(w * 0.32f, h * 0.58f), Offset(w * 0.56f, h * 0.58f), 1.7.dp.toPx(), StrokeCap.Round)
    }
}
