/* Liora 0.1.0 • one instance per analysis worker. */
#include "liora_stems.h"

#include <stdint.h>

#define EXPORT(name) __attribute__((export_name(#name)))
enum { INPUT_FRAMES = 16384, OUTPUT_ROWS = 1024, CLOCK_STEP = LIORA_STEM_RATE / 60 };

static liora_separator *separator;
static _Alignas(16) unsigned char weights[10038732];
static float stereo[2 * INPUT_FRAMES];
static float rows[OUTPUT_ROWS][4];
static unsigned produced;
static uint64_t next;
static liora_rhythm last;

/* A callback can report many accents from a single input block. Resample the
   snapshots on the original song clock and never query just the last one. */
static void capture(void *user, const liora_rhythm *value)
{
    (void)user;
    while (next < value->position_frame) {
        if (produced == OUTPUT_ROWS) {
            produced++;
            return;
        }
        if (produced > OUTPUT_ROWS) return;
        rows[produced][0] = last.gentle;
        rows[produced][1] = last.brightness;
        rows[produced][2] = last.brightness + 0.35f * (last.pulse - last.brightness);
        rows[produced][3] = last.pulse;
        ++produced;
        next += CLOCK_STEP;
    }
    last = *value;
}

EXPORT(model) unsigned char *model(void) { return weights; }
EXPORT(input) float *input(void) { return stereo; }
EXPORT(output) float *output(void) { return &rows[0][0]; }

EXPORT(open) int start(void)
{
    if (separator) return -1;
    liora_stem_config config = {
        .backend = LIORA_VOICE_ECO, .threads = 1, .lookahead_ms = 7000,
        .layer_limit = 10, .on_rhythm = capture
    };
    char error[256];
    if (liora_separator_create_from_memory(&separator, &config, weights, sizeof weights,
                                           error, sizeof error) != LIORA_OK) return -1;
    return liora_separator_delay_frames(separator);
}

EXPORT(reset) void rewind_song(void)
{
    liora_separator_reset(separator);
    next = 0;
    last = (liora_rhythm){0};
}

/* Negative = error. Zero input drains the whole remaining lookahead at EOF. */
EXPORT(process) int process(unsigned frames)
{
    if (frames > INPUT_FRAMES) return -1;
    produced = 0;
    liora_status status = frames ? liora_separator_push(separator, stereo, frames)
                                 : liora_separator_finish(separator);
    return status == LIORA_OK && produced <= OUTPUT_ROWS ? (int)produced : -1;
}
