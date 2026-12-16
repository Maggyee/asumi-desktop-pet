// Two small input-transparent Wayland surfaces. Only the pet's RGBA canvas
// and plain status text arrive on stdin. No desktop capture or game access.
#include <gtk4-layer-shell.h>
#include <glib-unix.h>
#include <math.h>
#include <stdint.h>
#include <unistd.h>
#include <stdio.h>

typedef struct { uint32_t type, x, y, width, height, flags, length; } Header;
static GtkWindow *pet, *bubble;
static GtkWidget *picture, *drawing;
static PangoLayout *layout;
static gboolean tail_right, thinking;
static double tail_y;
static guint animation;
static GMainLoop *loop;
static GByteArray *packets;

static void passthrough(GtkWidget *widget, gpointer unused) {
    (void)unused;
    GdkSurface *surface = gtk_native_get_surface(GTK_NATIVE(widget));
    cairo_region_t *empty = cairo_region_create();
    gdk_surface_set_input_region(surface, empty);
    cairo_region_destroy(empty);
}

static GtkWindow *layer(const char *name, GtkWidget *child) {
    GtkWindow *win = GTK_WINDOW(gtk_window_new());
    gtk_window_set_decorated(win, FALSE);
    gtk_window_set_resizable(win, FALSE);
    gtk_widget_set_can_target(GTK_WIDGET(win), FALSE);
    gtk_widget_set_focusable(GTK_WIDGET(win), FALSE);
    gtk_window_set_child(win, child);
    gtk_layer_init_for_window(win);
    gtk_layer_set_namespace(win, name);
    gtk_layer_set_layer(win, GTK_LAYER_SHELL_LAYER_OVERLAY);
    gtk_layer_set_keyboard_mode(win, GTK_LAYER_SHELL_KEYBOARD_MODE_NONE);
    gtk_layer_set_exclusive_zone(win, -1);
    gtk_layer_set_anchor(win, GTK_LAYER_SHELL_EDGE_TOP, TRUE);
    gtk_layer_set_anchor(win, GTK_LAYER_SHELL_EDGE_LEFT, TRUE);
    g_signal_connect_after(win, "realize", G_CALLBACK(passthrough), NULL);
    g_signal_connect_after(win, "map", G_CALLBACK(passthrough), NULL);
    return win;
}

static void place(GtkWindow *win, int x, int y, int w, int h) {
    gtk_layer_set_margin(win, GTK_LAYER_SHELL_EDGE_LEFT, x);
    gtk_layer_set_margin(win, GTK_LAYER_SHELL_EDGE_TOP, y);
    gtk_window_set_default_size(win, w, h);
    gtk_widget_set_visible(GTK_WIDGET(win), TRUE);
}

static void outline(cairo_t *cr, int width, int height) {
    const double x = 6, y = 5, w = width - 24, h = height - 13, r = 15;
    cairo_save(cr);
    if (!tail_right) { cairo_translate(cr, width, 0); cairo_scale(cr, -1, 1); }
    cairo_new_sub_path(cr);
    cairo_arc(cr, x + w - r, y + r, r, -G_PI_2, 0);
    cairo_line_to(cr, x + w, tail_y - 7);
    cairo_curve_to(cr, x+w+2, tail_y-2, x+w+8, tail_y+1, x+w+12, tail_y+2);
    cairo_curve_to(cr, x+w+9, tail_y+5, x+w+4, tail_y+6, x+w-1, tail_y+6);
    cairo_arc(cr, x+w-r, y+h-r, r, 0, G_PI_2);
    cairo_arc(cr, x+r, y+h-r, r, G_PI_2, G_PI);
    cairo_arc(cr, x+r, y+r, r, G_PI, G_PI*1.5);
    cairo_close_path(cr);
    cairo_restore(cr);
}

static void draw_bubble(GtkDrawingArea *area, cairo_t *cr, int w, int h, gpointer data) {
    (void)area; (void)data;
    cairo_save(cr);
    cairo_translate(cr, 0, 2);
    outline(cr, w, h);
    cairo_set_source_rgba(cr, 0, 0, 0, .19);
    cairo_set_line_width(cr, 3);
    cairo_stroke_preserve(cr); cairo_fill(cr);
    cairo_restore(cr);
    outline(cr, w, h);
    cairo_set_source_rgba(cr, .146, .146, .185, .975);
    cairo_fill_preserve(cr);
    cairo_set_source_rgba(cr, .78, .79, .98, .55);
    cairo_set_line_width(cr, 1);
    cairo_stroke(cr);
    int tw, th;
    pango_layout_get_pixel_size(layout, &tw, &th);
    const double left = tail_right ? 20 : 32, mid = (h - 3) / 2.;
    cairo_move_to(cr, left, mid - th / 2.);
    cairo_set_source_rgb(cr, .96, .955, 1);
    pango_cairo_show_layout(cr, layout);
    if (thinking) {
        double t = g_get_monotonic_time() / 1000000.;
        for (int i = 0; i < 3; i++) {
            double v = MAX(0., sin(4.8*t - i*1.2));
            cairo_set_source_rgba(cr, .76, .79, 1, .55 + .45*v);
            cairo_arc(cr, left+tw+9+i*7, mid+2-3*v, 2, 0, 2*G_PI);
            cairo_fill(cr);
        }
    }
}

static gboolean pulse(gpointer unused) {
    (void)unused;
    gtk_widget_queue_draw(drawing);
    return G_SOURCE_CONTINUE;
}

static void show_bubble(Header hd, const guint8 *bytes) {
    if (animation) { g_source_remove(animation); animation = 0; }
    if (!hd.length) { gtk_widget_set_visible(GTK_WIDGET(bubble), FALSE); return; }
    tail_right = hd.flags & 1;
    thinking = hd.flags & 2;
    pango_layout_set_text(layout, (const char *)bytes, hd.length);
    pango_layout_set_width(layout, MIN(248, (int)hd.width - 80) * PANGO_SCALE);
    int tw, th;
    pango_layout_get_pixel_size(layout, &tw, &th);
    int w = tw + 52 + (thinking ? 28 : 0), h = MAX(57, th+33);
    int x = CLAMP(tail_right ? (int)hd.x-w+6 : (int)hd.x-6, 0, (int)hd.width-w);
    int y = CLAMP((int)hd.y-h/2-8, 0, (int)hd.height-h);
    tail_y = CLAMP((int)hd.y-y-4, 22, h-26);
    place(bubble, x, y, w, h);
    gtk_widget_queue_draw(drawing);
    if (thinking) animation = g_timeout_add(80, pulse, NULL);
}

static gboolean dispatch(Header hd, const guint8 *bytes) {
    if (hd.width > 32768 || hd.height > 32768 || hd.x > 32768 || hd.y > 32768) return FALSE;
    if (hd.type == 1) {
        if (!hd.length) gtk_widget_set_visible(GTK_WIDGET(pet), FALSE);
        else {
            if (!hd.width || !hd.height || hd.width > 640 || hd.height > 640 ||
                hd.length != hd.width * hd.height * 4) return FALSE;
            GBytes *frame = g_bytes_new(bytes, hd.length);
            GdkTexture *texture = gdk_memory_texture_new(hd.width, hd.height,
                GDK_MEMORY_R8G8B8A8, frame, hd.width * 4);
            gtk_picture_set_paintable(GTK_PICTURE(picture), GDK_PAINTABLE(texture));
            g_object_unref(texture); g_bytes_unref(frame);
            if (!gtk_widget_get_visible(GTK_WIDGET(pet))) {
                int width = hd.flags ? hd.flags >> 16 : hd.width;
                int height = hd.flags ? hd.flags & 0xffff : hd.height;
                if (!width || !height || width > 32768 || height > 32768) return FALSE;
                place(pet, hd.x, hd.y, width, height);
            }
        }
        puts("frame"); fflush(stdout);
    } else if (hd.type == 2) {
        if (hd.length > 2048 || (hd.length && (hd.width < 100 || hd.height < 100 ||
            !g_utf8_validate((const char *)bytes, hd.length, NULL)))) return FALSE;
        show_bubble(hd, bytes);
    } else return FALSE;
    return TRUE;
}

static gboolean read_packets(gint fd, GIOCondition condition, gpointer unused) {
    (void)condition; (void)unused;
    guint8 buf[65536];
    ssize_t n = read(fd, buf, sizeof buf);
    if (n <= 0) goto finish;
    g_byte_array_append(packets, buf, n);
    while (packets->len >= sizeof(Header)) {
        Header hd;
        memcpy(&hd, packets->data, sizeof hd);
        if (hd.length > 640*640*4) goto finish;
        if (packets->len < sizeof hd + hd.length) break;
        if (!dispatch(hd, packets->data + sizeof hd)) goto finish;
        g_byte_array_remove_range(packets, 0, sizeof hd + hd.length);
    }
    return G_SOURCE_CONTINUE;
finish:
    g_main_loop_quit(loop);
    return G_SOURCE_REMOVE;
}

int main(void) {
    if (!gtk_init_check() || !gtk_layer_is_supported()) return 1;
    GtkCssProvider *css = gtk_css_provider_new();
    gtk_css_provider_load_from_string(css, "window { background:transparent; box-shadow:none; border:none; }");
    gtk_style_context_add_provider_for_display(gdk_display_get_default(),
        GTK_STYLE_PROVIDER(css), GTK_STYLE_PROVIDER_PRIORITY_APPLICATION);
    picture = gtk_picture_new();
    gtk_picture_set_can_shrink(GTK_PICTURE(picture), TRUE);
    gtk_picture_set_content_fit(GTK_PICTURE(picture), GTK_CONTENT_FIT_FILL);
    pet = layer("asumi-game", picture);
    drawing = gtk_drawing_area_new();
    bubble = layer("asumi-speech", drawing);
    layout = gtk_widget_create_pango_layout(drawing, "");
    PangoFontDescription *font = pango_font_description_from_string("Noto Sans CJK SC Medium 14px");
    pango_layout_set_font_description(layout, font);
    pango_font_description_free(font);
    pango_layout_set_wrap(layout, PANGO_WRAP_WORD_CHAR);
    pango_layout_set_spacing(layout, 2 * PANGO_SCALE);
    gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(drawing), draw_bubble, NULL, NULL);
    packets = g_byte_array_new();
    loop = g_main_loop_new(NULL, FALSE);
    g_unix_fd_add(STDIN_FILENO, G_IO_IN | G_IO_HUP | G_IO_ERR, read_packets, NULL);
    puts("ready"); fflush(stdout);
    g_main_loop_run(loop);
    return 0;
}
