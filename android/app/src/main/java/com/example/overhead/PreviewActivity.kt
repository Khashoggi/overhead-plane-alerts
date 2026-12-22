package com.example.overhead
import android.app.Activity
import android.os.Bundle
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
class PreviewActivity : Activity() {
    override fun onCreate(b: Bundle?) {
        super.onCreate(b)
        val d = resources.displayMetrics.density
        val col = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setBackgroundColor(0xFF888888.toInt()); setPadding(40, 200, 0, 0) }
        fun add(w: Int, h: Int) {
            val f = FrameLayout(this)
            f.addView(PlaneWidget.draw(this).apply(applicationContext, f))
            col.addView(f, LinearLayout.LayoutParams((w * d).toInt(), (h * d).toInt()).apply { bottomMargin = 30 })
        }
        add(150, 150); add(310, 150)      // whatever the running app saved
        val t = System.currentTimeMillis()
        PlaneWidget.update(this, """{"t":$t,"today":128,"last":{"t":$t,"name":"UAL1175","kind":"McDonnell Douglas MD-80 Super","alt":"14,000 ft"}}""")
        add(150, 150); add(130, 110)
        setContentView(col)
    }
}
