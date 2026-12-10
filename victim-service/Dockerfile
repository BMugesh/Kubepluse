# Stage 1: Build executable Spring Boot JAR using Maven and Java 21
FROM maven:3.9-eclipse-temurin-21 AS builder

WORKDIR /build

COPY pom.xml .
RUN mvn -B -ntp dependency:go-offline

COPY src ./src
RUN mvn -B -ntp clean package \
    && find target -maxdepth 1 -name '*.jar' ! -name '*.original' -exec cp {} /build/app.jar \;

# Stage 2: Lightweight non-root Java 21 JRE runtime
FROM eclipse-temurin:21-jre-alpine

RUN addgroup -g 10001 -S kubepulse \
    && adduser -u 10001 -S kubepulse -G kubepulse

WORKDIR /app

COPY --from=builder --chown=10001:10001 /build/app.jar /app/app.jar

USER 10001:10001

EXPOSE 8080

ENTRYPOINT ["java", "-XX:MaxRAMPercentage=75.0", "-XX:InitialRAMPercentage=50.0", "-jar", "/app/app.jar"]
