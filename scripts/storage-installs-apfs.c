#include <stdio.h>
#include <sys/clonefile.h>

// Unlike cp -c, clonefile doesn't silently fall back to a full copy. The
// caller validates each install tree before and after this recursive clone.
int main(int argc, char **argv) {
    if (argc != 3) return 2;
    if (clonefile(argv[1], argv[2], CLONE_NOFOLLOW | CLONE_NOOWNERCOPY) != 0) {
        perror("clonefile");
        return 1;
    }
    return 0;
}
