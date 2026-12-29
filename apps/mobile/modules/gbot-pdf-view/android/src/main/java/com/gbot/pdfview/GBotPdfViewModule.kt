package com.gbot.pdfview

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** A PDF drawn with the system PdfRenderer; Android's WebView cannot show one. */
class GBotPdfViewModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("GBotPdfView")

    View(GBotPdfView::class) {
      Events("onLoadError")
      Prop("uri") { view: GBotPdfView, uri: String -> view.load(uri) }
      OnViewDestroys { view: GBotPdfView -> view.release() }
    }
  }
}
