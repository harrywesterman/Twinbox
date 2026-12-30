FROM git.edano.eu/sextant/sextant:0.94.0@sha256:4e6d2730788a076bce43f3c836a97f6c9ba16f252e36360bfc707d9674621862
USER root
RUN apk add --no-cache git-daemon \
  && test -x "$(git --exec-path)/git-http-backend"
USER 65532:65532
