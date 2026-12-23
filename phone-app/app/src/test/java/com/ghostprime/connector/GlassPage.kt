package com.ghostprime.connector

import android.content.Context
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import androidx.core.content.ContextCompat

/** One [colour] behind the glass, or nothing but the wall, and pieces of glass on top. All in dp. */
class Desk(c: Context, colour: Int = 0) : FrameLayout(c) {
    val backdrop = GlassBackdrop(c)
    fun px(dp: Int) = Gp.px(context, dp)

    init {
        addView(backdrop)
        if (colour != 0) backdrop.addView(View(c).apply { setBackgroundColor(colour) })
    }

    /** Puts [v] at [x], [y] over the backdrop. */
    fun <V : View> put(v: V, x: Int, y: Int, w: Int, h: Int): V =
        v.also { addView(it, LayoutParams(px(w), px(h)).apply { leftMargin = px(x); topMargin = px(y) }) }

    fun glass(cut: Cut, x: Int, y: Int, w: Int, h: Int, radius: Int = 24): GlassLayout =
        put(GlassLayout(context).apply { glass.cut = cut; glass.radius = px(radius).toFloat() }, x, y, w, h)
}

/** Every kind of glass over the busiest things that can scroll under it: for GlassTest, and for the eye (build/screens/glass-*.png). */
class GlassPage(c: Context) : FrameLayout(c) {
    val backdrop = GlassBackdrop(c)
    val scroll = ScrollView(c)
    val header = GlassLayout(c)
    val tabs = GlassChoice(c)
    val running = GlassLayout(c)
    val waiting = GlassLayout(c)
    val done = GlassLayout(c)
    val panel = GlassLayout(c)
    val sheet = GlassLayout(c)
    val mode = GlassChoice(c)
    val composer = GlassLayout(c)

    private fun px(v: Int) = Gp.px(context, v)
    private fun col(id: Int) = Gp.color(context, id)
    private fun box(w: Int, h: Int, gravity: Int, l: Int = 0, t: Int = 0, r: Int = 0, b: Int = 0) =
        LayoutParams(if (w > 0) px(w) else w, if (h > 0) px(h) else h, gravity).apply { setMargins(px(l), px(t), px(r), px(b)) }
    private fun row(w: Int, h: Int, weight: Float = 0f, l: Int = 0, t: Int = 0, r: Int = 0, b: Int = 0) =
        LinearLayout.LayoutParams(if (w > 0) px(w) else w, if (h > 0) px(h) else h, weight).apply { setMargins(px(l), px(t), px(r), px(b)) }
    private fun words(style: Int, s: String, colour: Int = R.color.gp_text_1) = Gp.text(context, style, s).apply { setTextColor(col(colour)) }
    private fun plain(colour: Int, radius: Int) = GradientDrawable().apply { setColor(colour); cornerRadius = px(radius).toFloat() }
    private fun button(s: String, look: Int, colour: Int) = words(R.style.Ghost_Title, s, colour).apply { setBackgroundResource(look); gravity = Gravity.CENTER; textSize = 15f }
    private fun icon(res: Int, tint: Int = R.color.gp_text_1) = Gp.icon(context, res, 20, tint)

    init {
        addView(backdrop, box(MATCH_PARENT, MATCH_PARENT, 0))
        backdrop.addView(scroll, box(MATCH_PARENT, MATCH_PARENT, 0))
        scroll.addView(content())
        scroll.isVerticalScrollBarEnabled = false
        backdrop.fade(px(110), px(110))

        header.apply {
            glass.radius = px(99).toFloat()
            gravity = Gravity.CENTER_VERTICAL
            setPadding(px(18), 0, px(8), 0)
            addView(ImageView(context).apply { setImageDrawable(ContextCompat.getDrawable(context, R.drawable.ic_ghost)) }, row(26, 26))
            addView(words(R.style.Ghost_Name, "Ghost-Prime"), row(0, WRAP_CONTENT, 1f, l = 10))
            addView(LinearLayout(context).apply {
                background = GlassDrawable(context, px(99).toFloat(), GlassBody.WELL)
                gravity = Gravity.CENTER_VERTICAL
                setPadding(px(12), 0, px(12), 0)
                addView(View(context).apply { background = plain(col(R.color.gp_success), 9) }, row(7, 7, r = 7))
                addView(words(R.style.Ghost_Body, "Ready", R.color.gp_text_2).apply { textSize = 13f })
            }, row(WRAP_CONTENT, 32, r = 6))
            addView(FrameLayout(context).apply { addView(icon(R.drawable.ic_settings)) }, row(40, 40))
        }
        addView(header, box(MATCH_PARENT, 56, Gravity.TOP, 14, 34, 14))

        tabs.set("Assistant", "Connection", "Control laptop")
        addView(tabs, box(MATCH_PARENT, WRAP_CONTENT, Gravity.TOP, 14, 98, 14))
        tabs.choose(0)

        for ((piece, res, at) in listOf(Triple(running, R.color.gp_accent, 0), Triple(waiting, R.color.gp_warn, 1), Triple(done, R.color.gp_success, 2))) piece.apply {
            glass.cut = Cut.CHIP
            glass.radius = px(99).toFloat()
            glass.tint(col(res))
            gravity = Gravity.CENTER
            addView(View(context).apply { background = plain(col(res), 9) }, row(8, 8, r = 8))
            addView(words(R.style.Ghost_Title, listOf("Running", "Your turn", "Done")[at]).apply { textSize = 14f })
        }.also { addView(it, box(118, 40, Gravity.TOP, 14 + at * 132, 164)) }

        panel.apply {
            glass.cut = Cut.PANEL
            orientation = LinearLayout.VERTICAL
            setPadding(px(18), px(16), px(18), px(16))
            addView(words(R.style.Ghost_Title, "Send it to Marie?"))
            addView(words(R.style.Ghost_Body, "The mail says you will be ten minutes late. It goes out as soon as you say yes.", R.color.gp_text_2), row(WRAP_CONTENT, WRAP_CONTENT, t = 6))
            addView(words(R.style.Ghost_Body, "Hi Marie, I am running ten minutes late.").apply {
                setBackgroundResource(R.drawable.glass_well); setPadding(px(12), px(10), px(12), px(10))
            }, row(MATCH_PARENT, WRAP_CONTENT, t = 12))
            addView(LinearLayout(context).apply {
                addView(button("Not now", R.drawable.glass_button, R.color.gp_text_1), row(0, 48, 1f))
                addView(button("Send", R.drawable.glass_primary, R.color.gp_text_on_accent), row(0, 48, 1f, l = 10))
            }, row(MATCH_PARENT, WRAP_CONTENT, t = 14))
        }
        addView(panel, box(MATCH_PARENT, WRAP_CONTENT, Gravity.TOP, 14, 268, 14))

        sheet.apply {
            glass.cut = Cut.SHEET
            glass.radius = px(24).toFloat()
            orientation = LinearLayout.VERTICAL
            setPadding(px(18), px(14), px(18), px(14))
            addView(words(R.style.Ghost_Title, "Liquid glass"))
            addView(words(R.style.Ghost_Body, "Auto picks what this phone can draw smoothly.", R.color.gp_text_2).apply { textSize = 13f }, row(WRAP_CONTENT, WRAP_CONTENT, t = 4))
        }
        addView(sheet, box(MATCH_PARENT, WRAP_CONTENT, Gravity.BOTTOM, 14, 0, 14, 172))

        mode.set("Talk", "Just do it")
        mode.glass.trim = px(5)
        addView(mode, box(210, WRAP_CONTENT, Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL, 0, 0, 0, 102))
        mode.choose(1)

        composer.apply {
            glass.radius = px(99).toFloat()
            gravity = Gravity.CENTER_VERTICAL
            setPadding(px(20), 0, px(7), 0)
            addView(words(R.style.Ghost_Body, "Ask Ghost-Prime…", R.color.gp_text_2), row(0, WRAP_CONTENT, 1f))
            addView(FrameLayout(context).apply { addView(icon(R.drawable.ic_mic)) }, row(44, 44))
            addView(FrameLayout(context).apply { setBackgroundResource(R.drawable.glass_primary); addView(icon(R.drawable.ic_send, R.color.gp_text_on_accent)) }, row(48, 48))
        }
        addView(composer, box(MATCH_PARENT, 62, Gravity.BOTTOM, 14, 0, 14, 32))
    }

    /** What scrolls: a chat with everything in it that is hard to read over. */
    private fun content() = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(px(16), px(40), px(16), px(260))
        val para = "The laptop is awake and the build went through. I moved the three old folders into the archive, and the report is on your desktop. Two things still need you: the invoice, and a reply to Marie."
        fun bubble(s: String) = words(R.style.Ghost_Body, s).apply {
            background = ContextCompat.getDrawable(context, R.drawable.bg_bubble_user); setPadding(px(16), px(11), px(16), px(11))
        }
        fun tile(b: GlassBody, title: String, s: String) = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            background = GlassDrawable(context, px(20).toFloat(), b)
            setPadding(px(16), px(14), px(16), px(14))
            addView(words(R.style.Ghost_Title, title).apply { textSize = 15f })
            addView(words(R.style.Ghost_Body, s, R.color.gp_text_2).apply { textSize = 14f }, row(WRAP_CONTENT, WRAP_CONTENT, t = 4))
        }
        addView(bubble("Tidy up my downloads"), row(WRAP_CONTENT, WRAP_CONTENT).apply { gravity = Gravity.END })
        addView(words(R.style.Ghost_Body, para), row(MATCH_PARENT, WRAP_CONTENT, t = 14))
        addView(View(context).apply { background = plain(Color.WHITE, 18) }, row(220, 76, t = 14))
        addView(words(R.style.Ghost_Title, "Open the invoice", R.color.gp_text_on_accent).apply { background = plain(col(R.color.gp_accent), 24); gravity = Gravity.CENTER }, row(MATCH_PARENT, 52, t = 14))
        addView(tile(GlassBody.TILE, "Steps", "Opened the files app. Moved 41 files. Checked that nothing is missing."), row(MATCH_PARENT, WRAP_CONTENT, t = 14))
        addView(words(R.style.Ghost_Body, para), row(MATCH_PARENT, WRAP_CONTENT, t = 14))
        addView(bubble("And write to Marie that I am running late"), row(WRAP_CONTENT, WRAP_CONTENT, t = 14).apply { gravity = Gravity.END })
        addView(LinearLayout(context).apply {
            for (x in listOf(Color.WHITE, Color.BLACK, col(R.color.gp_accent), 0xFF2E7BFF.toInt(), 0xFFFFD23F.toInt())) addView(View(context).apply { setBackgroundColor(x) }, row(0, 90, 1f))
        }, row(MATCH_PARENT, WRAP_CONTENT, t = 14))
        addView(tile(GlassBody.HOT, "Ideas", "Ask me to plan the week, or to find that photo from the summer."), row(MATCH_PARENT, WRAP_CONTENT, t = 14))
        addView(words(R.style.Ghost_Body, para), row(MATCH_PARENT, WRAP_CONTENT, t = 14))
        addView(tile(GlassBody.WELL, "Log", "12:04 done. 12:05 waiting for you."), row(MATCH_PARENT, WRAP_CONTENT, t = 14))
        addView(words(R.style.Ghost_Body, para), row(MATCH_PARENT, WRAP_CONTENT, t = 14))
        addView(words(R.style.Ghost_Title, "Open the invoice", R.color.gp_text_on_accent).apply { background = plain(col(R.color.gp_accent), 24); gravity = Gravity.CENTER }, row(MATCH_PARENT, 52, t = 14))
        addView(words(R.style.Ghost_Body, para), row(MATCH_PARENT, WRAP_CONTENT, t = 14))
        addView(words(R.style.Ghost_Body, para), row(MATCH_PARENT, WRAP_CONTENT, t = 14))
    }
}
