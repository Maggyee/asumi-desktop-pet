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
static PangoLayout *speech_layout, *pill_layout;
static gboolean tail_right, thinking, above_head, pill_mode, bubble_overlay;
static double tail_pos;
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

static GtkWindow *layer(const char *name, GtkWidget *child, GtkLayerShellLayer level) {
    GtkWindow *win = GTK_WINDOW(gtk_window_new());
    gtk_window_set_decorated(win, FALSE);
    gtk_window_set_resizable(win, FALSE);
    gtk_widget_set_can_target(GTK_WIDGET(win), FALSE);
    gtk_widget_set_focusable(GTK_WIDGET(win), FALSE);
    gtk_window_set_child(win, child);
    gtk_layer_init_for_window(win);
    gtk_layer_set_namespace(win, name);
    gtk_layer_set_layer(win, level);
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

static void outline_pill(cairo_t *cr, int width, int height) {
    const double x = 5, y = 4, w = width - 10, h = height - 10;
    const double r = MIN(h / 2., w / 2.);
    cairo_new_sub_path(cr);
    cairo_arc(cr, x + w - r, y + r, r, -G_PI_2, 0);
    cairo_arc(cr, x + w - r, y + h - r, r, 0, G_PI_2);
    cairo_arc(cr, x + r, y + h - r, r, G_PI_2, G_PI);
    cairo_arc(cr, x + r, y + r, r, G_PI, G_PI * 1.5);
    cairo_close_path(cr);
}

static void outline_above(cairo_t *cr, int width, int height) {
    const double x = 6, y = 5, w = width - 12, h = height - 20, r = 14;
    const double tx = CLAMP(tail_pos, x + r + 8, x + w - r - 8);
    cairo_new_sub_path(cr);
    cairo_arc(cr, x + w - r, y + r, r, -G_PI_2, 0);
    cairo_arc(cr, x + w - r, y + h - r, r, 0, G_PI_2);
    cairo_line_to(cr, tx + 6, y + h);
    cairo_curve_to(cr, tx + 3, y + h + 4, tx + 1, y + h + 8, tx, y + h + 9);
    cairo_curve_to(cr, tx - 1, y + h + 8, tx - 3, y + h + 4, tx - 6, y + h);
    cairo_arc(cr, x + r, y + h - r, r, G_PI_2, G_PI);
    cairo_arc(cr, x + r, y + r, r, G_PI, G_PI * 1.5);
    cairo_close_path(cr);
}

static void outline_side(cairo_t *cr, int width, int height) {
    const double x = 6, y = 5, w = width - 24, h = height - 13, r = 15;
    cairo_save(cr);
    if (!tail_right) { cairo_translate(cr, width, 0); cairo_scale(cr, -1, 1); }
    cairo_new_sub_path(cr);
    cairo_arc(cr, x + w - r, y + r, r, -G_PI_2, 0);
    cairo_line_to(cr, x + w, tail_pos - 7);
    cairo_curve_to(cr, x+w+2, tail_pos-2, x+w+8, tail_pos+1, x+w+12, tail_pos+2);
    cairo_curve_to(cr, x+w+9, tail_pos+5, x+w+4, tail_pos+6, x+w-1, tail_pos+6);
    cairo_arc(cr, x+w-r, y+h-r, r, 0, G_PI_2);
    cairo_arc(cr, x+r, y+h-r, r, G_PI_2, G_PI);
    cairo_arc(cr, x+r, y+r, r, G_PI, G_PI*1.5);
    cairo_close_path(cr);
    cairo_restore(cr);
}

static void outline(cairo_t *cr, int width, int height) {
    if (pill_mode) outline_pill(cr, width, height);
    else if (above_head) outline_above(cr, width, height);
    else outline_side(cr, width, height);
}

static void draw_bubble(GtkDrawingArea *area, cairo_t *cr, int w, int h, gpointer data) {
    (void)area; (void)data;
    cairo_save(cr);
    cairo_translate(cr, 0, 2);
    outline(cr, w, h);
    cairo_set_source_rgba(cr, 0, 0, 0, pill_mode ? .16 : .19);
    cairo_set_line_width(cr, pill_mode ? 2 : 3);
    cairo_stroke_preserve(cr); cairo_fill(cr);
    cairo_restore(cr);

    outline(cr, w, h);
    if (pill_mode) {
        cairo_set_source_rgba(cr, .118, .124, .165, .89);
        cairo_fill_preserve(cr);
        cairo_set_source_rgba(cr, .78, .80, .98, .36);
    } else {
        cairo_set_source_rgba(cr, .146, .148, .190, .965);
        cairo_fill_preserve(cr);
        cairo_set_source_rgba(cr, .78, .80, .98, .52);
    }
    cairo_set_line_width(cr, 1);
    cairo_stroke(cr);

    PangoLayout *active_layout = pill_mode ? pill_layout : speech_layout;
    int tw, th;
    pango_layout_get_pixel_size(active_layout, &tw, &th);
    if (pill_mode) {
        const double mid = (h - 2) / 2.;
        double left = (w - (tw + (thinking ? 13 : 0))) / 2.;
        if (thinking) {
            double t = g_get_monotonic_time() / 1000000.;
            double pulse_v = 0.5 + 0.5 * sin(3.6 * t);
            cairo_set_source_rgba(cr, .62, .74, 1.0, .48 + .50 * pulse_v);
            cairo_arc(cr, left + 3.2, mid, 3.0, 0, 2 * G_PI);
            cairo_fill(cr);
            left += 13;
        }
        cairo_move_to(cr, left, mid - th / 2.);
        cairo_set_source_rgb(cr, .92, .93, .99);
        pango_cairo_show_layout(cr, active_layout);
    } else {
        const double box_h = above_head ? (h - 15) : (h - 3);
        const double mid = above_head ? (5 + (box_h - 5) / 2.) : (box_h / 2.);
        const double left = above_head ? ((w - (tw + (thinking ? 24 : 0))) / 2.) : (tail_right ? 20 : 32);
        cairo_move_to(cr, left, mid - th / 2.);
        cairo_set_source_rgb(cr, .96, .955, 1);
        pango_cairo_show_layout(cr, active_layout);
        if (thinking) {
            double t = g_get_monotonic_time() / 1000000.;
            for (int i = 0; i < 3; i++) {
                double v = MAX(0., sin(4.8*t - i*1.2));
                cairo_set_source_rgba(cr, .76, .79, 1, .55 + .45*v);
                cairo_arc(cr, left+tw+8+i*7, mid+2-3*v, 2, 0, 2*G_PI);
                cairo_fill(cr);
            }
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
    tail_right = (hd.flags & 1) != 0;
    thinking = (hd.flags & 2) != 0;
    above_head = (hd.flags & 4) != 0;
    pill_mode = (hd.flags & 8) != 0;
    gboolean want_overlay = (hd.flags & 16) != 0;
    if (want_overlay != bubble_overlay) {
        bubble_overlay = want_overlay;
        gtk_layer_set_layer(bubble, bubble_overlay ? GTK_LAYER_SHELL_LAYER_OVERLAY : GTK_LAYER_SHELL_LAYER_TOP);
    }
    PangoLayout *active_layout = pill_mode ? pill_layout : speech_layout;
    pango_layout_set_text(active_layout, (const char *)bytes, hd.length);
    pango_layout_set_width(active_layout, MIN(pill_mode ? 240 : 224, (int)hd.width - 80) * PANGO_SCALE);
    int tw, th;
    pango_layout_get_pixel_size(active_layout, &tw, &th);
    int w, h, x, y;
    if (pill_mode) {
        w = tw + 30 + (thinking ? 13 : 0);
        h = MAX(32, th + 14);
        x = CLAMP((int)hd.x - w / 2, 10, MAX(10, (int)hd.width - w - 10));
        y = CLAMP((int)hd.y - h, 8, MAX(8, (int)hd.height - h - 8));
        tail_pos = w / 2.;
    } else if (above_head) {
        w = tw + 38 + (thinking ? 24 : 0);
        h = MAX(52, th + 34);
        x = CLAMP((int)hd.x - w / 2, 10, MAX(10, (int)hd.width - w - 10));
        y = CLAMP((int)hd.y - h, 8, MAX(8, (int)hd.height - h - 8));
        tail_pos = CLAMP((double)hd.x - x, 24, w - 24);
    } else {
        w = tw + 52 + (thinking ? 28 : 0);
        h = MAX(57, th + 33);
        x = CLAMP(tail_right ? (int)hd.x - w + 6 : (int)hd.x - 6, 0, MAX(0, (int)hd.width - w));
        y = CLAMP((int)hd.y - h / 2 - 8, 0, MAX(0, (int)hd.height - h));
        tail_pos = CLAMP((int)hd.y - y - 4, 22, h - 26);
    }
    place(bubble, x, y, w, h);
    gtk_widget_queue_draw(drawing);
    if (thinking) animation = g_timeout_add(pill_mode ? 110 : 80, pulse, NULL);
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
    pet = layer("asumi-game", picture, GTK_LAYER_SHELL_LAYER_OVERLAY);
    drawing = gtk_drawing_area_new();
    bubble_overlay = FALSE;
    bubble = layer("asumi-speech", drawing, GTK_LAYER_SHELL_LAYER_TOP);
    speech_layout = gtk_widget_create_pango_layout(drawing, "");
    PangoFontDescription *font = pango_font_description_from_string("Noto Sans CJK SC Medium 13.5px");
    pango_layout_set_font_description(speech_layout, font);
    pango_font_description_free(font);
    pango_layout_set_wrap(speech_layout, PANGO_WRAP_WORD_CHAR);
    pango_layout_set_spacing(speech_layout, 2 * PANGO_SCALE);
    pill_layout = gtk_widget_create_pango_layout(drawing, "");
    PangoFontDescription *pill_font = pango_font_description_from_string("Noto Sans CJK SC Medium 12px");
    pango_layout_set_font_description(pill_layout, pill_font);
    pango_font_description_free(pill_font);
    pango_layout_set_wrap(pill_layout, PANGO_WRAP_WORD_CHAR);
    gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(drawing), draw_bubble, NULL, NULL);
    packets = g_byte_array_new();
    loop = g_main_loop_new(NULL, FALSE);
    g_unix_fd_add(STDIN_FILENO, G_IO_IN | G_IO_HUP | G_IO_ERR, read_packets, NULL);
    puts("ready"); fflush(stdout);
    g_main_loop_run(loop);
    return 0;
}
