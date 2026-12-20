using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;

namespace Monad.Desktop {
    public static class Icons {
        static readonly Color TopColor = Color.FromArgb(98, 75, 148);
        static readonly Color BottomColor = Color.FromArgb(54, 39, 87);
        static readonly Color AccentColor = Color.FromArgb(224, 196, 251);

        public static void Save(string file) {
            var images = new List<byte[]>();
            int[] sizes = { 16, 24, 32, 48, 64, 128, 256 };
            foreach (int size in sizes) {
                using (var bmp = new Bitmap(size, size, PixelFormat.Format32bppArgb))
                using (var g = Graphics.FromImage(bmp))
                using (var bytes = new MemoryStream()) {
                    g.SmoothingMode = SmoothingMode.AntiAlias;
                    g.ScaleTransform(size / 64F, size / 64F);
                    var rect = new Rectangle(3, 3, 58, 58);
                    using (var path = new GraphicsPath())
                    using (var brush = new LinearGradientBrush(rect, TopColor, BottomColor, 60)) {
                        foreach (var arc in new[] { new[] { 3, 3, 180 }, new[] { 45, 3, 270 }, new[] { 45, 45, 0 }, new[] { 3, 45, 90 } })
                            path.AddArc(arc[0], arc[1], 16, 16, arc[2], 90);
                        path.CloseFigure();
                        g.FillPath(brush, path);
                    }
                    using (var pen = new Pen(Color.FromArgb(250, 245, 239), 3.8F))
                    using (var accent = new SolidBrush(AccentColor)) {
                        pen.LineJoin = LineJoin.Round;
                        pen.StartCap = LineCap.Round;
                        pen.EndCap = LineCap.Round;
                        g.DrawArc(pen, 18, 17, 28, 29, 0, 180);
                        g.DrawLine(pen, 18, 20, 18, 32);
                        g.DrawLine(pen, 46, 20, 46, 32);
                        g.FillEllipse(accent, 28, 15, 8, 8);
                    }
                    bmp.Save(bytes, ImageFormat.Png);
                    images.Add(bytes.ToArray());
                }
            }
            using (var w = new BinaryWriter(File.Create(file))) {
                w.Write((ushort)0);
                w.Write((ushort)1);
                w.Write((ushort)sizes.Length);
                int offset = 6 + 16 * sizes.Length;
                for (int i = 0; i < sizes.Length; i++) {
                    w.Write((byte)(sizes[i] % 256));
                    w.Write((byte)(sizes[i] % 256));
                    w.Write((ushort)0);
                    w.Write((ushort)1);
                    w.Write((ushort)32);
                    w.Write(images[i].Length);
                    w.Write(offset);
                    offset += images[i].Length;
                }
                foreach (var bytes in images) w.Write(bytes);
            }
        }
    }
}
