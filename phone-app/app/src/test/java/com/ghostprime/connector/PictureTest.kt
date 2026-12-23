package com.ghostprime.connector

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.Paint
import android.graphics.RenderEffect
import android.graphics.RenderNode
import android.graphics.RuntimeShader
import android.graphics.Shader
import android.view.View
import android.widget.FrameLayout
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** The pictures the other tests take are only worth looking at while they show what a phone's graphics chip would draw. */
@RunWith(AndroidJUnit4::class)
class PictureTest {
    @get:Rule val phone = Phone()

    /** Black on the left and white on the right, seen through a blur, then a shader (black turns blue, white turns red),
     *  then a colour filter (half as bright). */
    private class Lens(c: Context) : View(c) {
        private val behind = RenderNode("behind")
        private val lens = RenderNode("lens")
        private val shader = RuntimeShader("uniform shader src; half4 main(float2 p) { half light = src.eval(p).r; return half4(light, 0, 1 - light, 1); }")
        private val dim = ColorMatrixColorFilter(ColorMatrix().apply { setScale(.5f, .5f, .5f, 1f) })

        override fun onDraw(canvas: Canvas) {
            for (n in listOf(behind, lens)) n.setPosition(0, 0, width, height)
            behind.beginRecording().apply {
                drawColor(Color.BLACK)
                drawRect(width / 2f, 0f, width.toFloat(), height.toFloat(), Paint().apply { color = Color.WHITE })
            }
            behind.endRecording()
            lens.setRenderEffect(RenderEffect.createColorFilterEffect(dim,
                RenderEffect.createChainEffect(RenderEffect.createRuntimeShaderEffect(shader, "src"), RenderEffect.createBlurEffect(20f, 20f, Shader.TileMode.CLAMP))))
            lens.beginRecording().drawRenderNode(behind)
            lens.endRecording()
            canvas.drawRenderNode(lens)
        }
    }

    @Test fun blurAndShadersAreInThem() {
        phone.open().addContentView(Lens(phone.activity), FrameLayout.LayoutParams(400, 200))
        phone.rest()
        val picture = phone.picture("blur-and-shader")
        fun at(x: Int) = picture.getPixel(x, 100).let { Triple(Color.red(it), Color.green(it), Color.blue(it)) }
        val (left, edge, right) = listOf(at(20), at(200), at(380))
        assertTrue("the shader and the filter: $left, $right", left.first < 5 && left.third in 120..135 && right.first in 120..135 && right.third < 5)
        assertTrue("the blur: $edge", edge.first in 45..85 && edge.third in 45..85)
        assertTrue("and it fades: ${at(185)}, ${at(215)}", at(185).first in 5 until edge.first && at(215).first in edge.first + 1..122)
    }
}
