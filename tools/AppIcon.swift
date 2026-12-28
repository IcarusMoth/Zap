import AppKit

// Draw the menu bar bolt in a rounded app tile at each native icon size.
let output = URL(fileURLWithPath: CommandLine.arguments[1])
for (points, scale) in [16,32,128,256,512].flatMap({ sz in [(sz,1),(sz,2)] }) {
    let n = points * scale
    let bmp = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: n, pixelsHigh: n,
        bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    let ctx = NSGraphicsContext(bitmapImageRep: bmp)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = ctx
    let g = ctx.cgContext
    g.scaleBy(x: CGFloat(n)/1024, y: CGFloat(n)/1024)
    let box = NSBezierPath(roundedRect: NSRect(x: 100,y:100,width:824,height:824),xRadius:190,yRadius:190)
    let start = NSColor(white:0.025,alpha:1)
    let end = NSColor(white:0.16,alpha:1)
    g.saveGState()
    g.setShadow(offset: CGSize(width:0,height:-0.012*CGFloat(n)), blur: 0.026*CGFloat(n),color: NSColor.black.withAlphaComponent(0.26).cgColor)
    start.setFill()
    box.fill()
    g.restoreGState()
    NSGradient(starting:start, ending:end)?.draw(in:box,angle:115)
    NSColor.white.withAlphaComponent(0.36).setStroke()
    box.lineWidth = 8
    box.stroke()
    let bolt = NSBezierPath()
    bolt.move(to:NSPoint(x:565,y:807))
    for (x,y) in [(298,468),(487,468),(421,217),(731,563),(537,563),(614,807)] {
        bolt.line(to: NSPoint(x:x,y:y))
    }
    bolt.close()
    NSColor(white:0.98,alpha:1).set()
    bolt.lineJoinStyle = .round
    bolt.lineWidth = 21
    bolt.fill()
    bolt.stroke()
    ctx.flushGraphics()
    NSGraphicsContext.restoreGraphicsState()
    let file = "icon_\(points)x\(points)" + (scale == 2 ? "@2x" : "") + ".png"
    try bmp.representation(using:.png,properties:[:])!.write(to:output.appendingPathComponent(file))
}
