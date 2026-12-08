---
name: prompt-craft
description: Triết lý làm việc với AI của Lauren (Poteto/xAI) - 8 nguyên tắc cốt lõi + 12 prompt thực tế để giao tiếp rõ ràng, đặt mục tiêu lớn, kiểm chứng bằng bằng chứng thực tế và chuyển lỗi lặp lại thành kiểm tra tự động
license: MIT
compatibility: opencode
metadata:
  audience: all-developers
  scope: prompt-engineering
---

# Prompt Craft - Triết lý làm việc với AI của Lauren (Poteto/xAI)

Bộ skill này tổng hợp và biên soạn lại tư tưởng của Lauren (@poteto), người phụ trách Grok Bot tại xAI, không xuất thân từ ngành lập trình nhưng đã hợp nhất hơn 2.500 PR vào môi trường sản phẩm trong một tháng thông qua việc giao tiếp với AI.

Triết lý cốt lõi: **Làm thế nào để diễn đạt yêu cầu thật rõ ràng, giúp một cỗ máy xử lý nhanh vượt xa con người hiểu đúng mục tiêu, sau đó sử dụng mã nguồn và cơ chế kiểm tra để đảm bảo chất lượng.**

---

## 8 Nguyên tắc cốt lõi

### 1. Đặt mục tiêu lớn đến mức tưởng như phi thực tế
Prompt của bạn nên có chút gì đó "điên rồ" và tham vọng. Đừng tự giới hạn khả năng của AI bằng những mục tiêu quá nhỏ.
Thay vì: "Tối ưu một chút", "Sửa vài lỗi nhỏ", hãy thử: "Làm cho hệ thống này nhanh hơn 100 lần", "Loại bỏ toàn bộ phần dư thừa", "Tìm mọi lỗi tiềm ẩn", "Kiểm chứng toàn bộ các giả định của hệ thống".
Điều quan trọng là yêu cầu AI tìm kiếm phương án tốt hơn thay vì mặc định chỉ cải thiện một chút.

### 2. Yêu cầu AI diễn đạt lại mục tiêu bằng lời của nó trước khi bắt tay làm
Khi yêu cầu phức tạp, lịch sử trò chuyện dài hoặc phải tiếp nhận dự án xa lạ, hãy yêu cầu AI nhắc lại mục tiêu trước khi viết mã hoặc thực hiện công việc.
AI có thể hiểu sai yêu cầu ngay từ đầu. Nếu hiểu sai, nó có thể làm rất nhiều việc nhưng đi sai hướng. Một câu lệnh yêu cầu diễn đạt lại mục tiêu giúp phát hiện vấn đề này ngay từ đầu.
Lưu ý: Đừng vội đưa ra suy đoán hoặc giải pháp mà bạn nghĩ là đúng trước khi AI tự diễn đạt lại vấn đề.

### 3. Đừng chỉ yêu cầu AI thực hiện những thay đổi nhỏ nhất
Những bản vá nhanh đôi khi gây hại. Khi yêu cầu Agent thực hiện thay đổi nhỏ nhất hoặc nhanh nhất, bạn có thể khiến nó viết ra những đoạn mã tệ hơn.
Một bản sửa lỗi tạm thời hôm nay có thể trở thành tiền lệ xấu cho những lần chỉnh sửa tiếp theo. Các AI Agent sau đó có thể tiếp tục sao chép cách viết đó.
Đừng chỉ sửa triệu chứng. Hãy giải quyết nguyên nhân. Yêu cầu AI tìm nguyên nhân gốc rễ, sửa lại cấu trúc và loại bỏ những vấn đề tồn tại lâu dài.

### 4. Thêm cụm từ "Dựa trên bằng chứng thực tế" (Be empirical) vào prompt
Khi kiểm tra lỗi hệ thống, hiệu suất hoặc dữ liệu, vấn đề lớn nhất là AI có thể nhìn qua một vài thông tin rồi đưa ra kết luận dựa trên suy đoán.
Thay vào đó, hãy yêu cầu AI:
- Kiểm tra nhật ký hệ thống thực tế.
- Đọc các tệp dữ liệu liên quan.
- Chạy lệnh kiểm tra.
- Thu thập số liệu quan sát được.
- Đưa ra kết luận dựa trên bằng chứng.
Điều kiện quan trọng: AI phải thực sự có quyền truy cập vào các tệp, dữ liệu hoặc môi trường cần kiểm tra.

### 5. Học thêm các thuật ngữ chuyên ngành để biết cách đặt câu hỏi tốt hơn
Bạn chỉ có thể yêu cầu những thứ mà trí tưởng tượng của bạn có thể hình dung ra. Hãy học thêm các thuật ngữ chuyên ngành (ví dụ: Optimistic UI, Graceful Degradation, Progressive Disclosure, Information Scent, Liveness, Deadlock Freedom, Linearizability, Vacuously True...).
Thay vì chỉ nói "Hãy làm giao diện đẹp, hiện đại và cao cấp", hãy yêu cầu AI liệt kê những thuật ngữ chuyên ngành về thiết kế giao diện, giải thích chúng và giúp bạn viết lại yêu cầu.

### 6. Tài liệu hướng dẫn quá dài đôi khi khiến AI hoạt động kém hơn
Phần lớn văn bản phi cấu trúc dành cho Agent trong một dự án có thể trở thành gánh nặng thay vì trợ giúp.
Thay vì viết quá nhiều quy tắc bằng văn bản, hãy chuyển những yêu cầu có thể kiểm chứng thành mã nguồn, kiểu dữ liệu, quy tắc Lint và bài kiểm thử tự động.
Thay vì viết "Không được truyền dữ liệu sai định dạng vào hàm này", hãy sử dụng hệ thống kiểm tra kiểu dữ liệu để ngăn dữ liệu sai ngay từ đầu.

Cách kiểm tra xem tài liệu hướng dẫn có thực sự hữu ích hay không: Kiểm tra toàn bộ văn bản phi cấu trúc dành cho AI Agent trong dự án (AGENTS.md, Skills, quy tắc Cursor, tài liệu kiến trúc...). Tìm cách thay thế càng nhiều nội dung văn bản càng tốt bằng mã nguồn có thể thực thi, hệ thống kiểu dữ liệu, quy tắc Lint và các bài kiểm thử tự động. So sánh ba trường hợp: (1) Sử dụng toàn bộ quy tắc hiện tại, (2) Chỉ sử dụng bộ quy tắc đã tinh giản, (3) Không sử dụng quy tắc bổ sung nào. Loại bỏ những hướng dẫn không tạo ra sự cải thiện rõ ràng.

### 7. Bắt đầu đơn giản, quan sát lỗi lặp lại rồi chuyển chúng thành kiểm tra tự động
Hãy bắt đầu từ con số không. Đừng tải plugin hay Skill nào. Cũng đừng vội viết AGENTS.md. Hãy sử dụng prompt đơn giản nhất và quan sát những lỗi mà AI thường xuyên mắc phải.
Khi một lỗi xuất hiện nhiều lần, hãy chuyển nó thành Skill, quy tắc Lint, kiểm tra tự động hoặc ràng buộc trong cấu trúc mã nguồn. Tốt hơn nữa, hãy thiết kế hệ thống sao cho AI không thể tạo ra những lỗi đó ngay từ đầu.
Viết một đoạn mã kiểm tra xác định thường tiết kiệm token và đáng tin cậy hơn việc viết hàng chục dòng hướng dẫn bằng văn bản.

### 8. pstack chỉ là giải pháp tạm thời, các quy trình cứng nhắc sẽ sớm lỗi thời
Đừng quá phụ thuộc vào những quy trình nhiều tầng, phức tạp và cố định. Thay vào đó, hãy đầu tư vào chất lượng mã nguồn, phân tích tĩnh, kiểm chứng tự động, cấu trúc dự án và những công cụ giúp quy trình tự kiểm soát chất lượng.
Không nên xem kỹ sư chỉ là một khoản chi phí cần cắt giảm. Thà có một đội ngũ nhỏ gồm những kỹ sư xuất sắc, có khả năng thử nghiệm và sáng tạo, còn hơn một đội ngũ lớn bị giới hạn bởi ngân sách token quá chặt chẽ.

---

## 12 Prompt thực tế

### PROMPT 1. Khi bạn chưa am hiểu lĩnh vực và chưa biết cách diễn đạt ý tưởng
**Khi nào nên sử dụng:** Bạn muốn làm một thứ thuộc lĩnh vực mình chưa biết, chỉ có ý tưởng sơ bộ, AI liên tục đưa ra những câu trả lời chung_GROUP hoặc bạn không biết phải sử dụng thuật ngữ chuyên ngành nào.
**Không nên sử dụng khi:** Bạn đã hiểu rõ yêu cầu, công việc rất đơn giản (khoảng 5 phút), hoặc việc nghiên cứu thêm chỉ khiến vấn đề phức tạp không cần thiết.

```
Tôi chưa am hiểu lĩnh vực này và chưa biết các thuật ngữ chuyên ngành chính xác. Hiện tại, tôi chỉ có một ý tưởng sơ bộ:

[Viết ý tưởng của bạn bằng ngôn ngữ đời thường]

Trước tiên, đừng vội thực hiện.

Hãy giúp tôi làm hai việc:

**1. Giúp tôi hiểu lĩnh vực này sâu hơn:**
- Liệt kê 5–8 thuật ngữ chuyên ngành thực sự quan trọng.
- Giải thích ý nghĩa từng thuật ngữ bằng ngôn ngữ dễ hiểu.
- Cho tôi biết những chuyên gia hàng đầu thường kiểm tra điều gì đầu tiên.
- Họ thường tham khảo những nguồn dữ liệu gốc nào?
- Có những việc quan trọng nào mà người mới như tôi thường không nghĩ đến?
- Làm thế nào để đánh giá khách quan kết quả có tốt hay không?

**2. Viết lại yêu cầu của tôi:**
Sử dụng những thuật ngữ chuyên ngành phù hợp để viết lại ý tưởng ban đầu thành một bản yêu cầu rõ ràng, sâu sắc và chuyên nghiệp hơn.
Tuy nhiên, không được mở rộng phạm vi công việc một cách không cần thiết.
Mục tiêu là giúp tôi hiểu đúng vấn đề và biết chính xác mình nên yêu cầu AI làm gì.
```

### PROMPT 2. Khi yêu cầu quá lộn xộn và sợ AI hiểu sai
**Khi nào nên sử dụng:** Lịch sử trò chuyện quá dài, có nhiều thông tin và ý tưởng chưa được sắp xếp, muốn giao một công việc lặp đi lặp lại cho AI tự động xử lý, hoặc có nhiều yêu cầu nhưng chưa biết đâu là mục tiêu chính.
**Không nên sử dụng khi:** Công việc đơn giản và bạn đã biết chính xác cách thực hiện, hoặc AI hỏi đi hỏi lại quá nhiều lần mà vẫn không thể thống nhất yêu cầu.

```
Trước tiên, đừng bắt tay thực hiện và cũng đừng vội đưa ra giải pháp.

Dưới đây là toàn bộ bối cảnh, thông tin và suy nghĩ của tôi về vấn đề này:

[Dán nội dung cuộc trò chuyện, ghi chú hoặc bản chuyển lời nói thành văn bản]

Hãy thực hiện hai việc:

**1. Xác định đúng mục tiêu của tôi**
Dùng ngôn ngữ đơn giản, dễ hiểu để diễn đạt lại:
- Tôi thực sự muốn đạt được điều gì?
- Vấn đề cốt lõi tôi đang cố gắng giải quyết là gì?
- Kết quả cuối cùng tôi mong muốn là gì?

Hãy diễn đạt bằng lời của bạn, không chỉ sao chép lại những gì tôi đã viết.

**2. Tìm những thông tin còn thiếu**
Kiểm tra xem tôi chưa nói rõ những vấn đề nào, chẳng hạn:
- Tiêu chí đánh giá đúng và sai.
- Nguồn dữ liệu cần sử dụng.
- Cách kiểm tra kết quả.
- Điều kiện nghiệm thu.
- Những tình huống cần hỏi lại tôi trước khi quyết định.

Nếu cần làm rõ, mỗi lần chỉ hỏi tôi một câu hỏi quan trọng nhất.
Chờ tôi trả lời và xác nhận rằng chúng ta đã hiểu thống nhất trước khi bắt đầu thực hiện.
Không tự ý suy đoán những thông tin quan trọng.
```

### PROMPT 3. Khi kiểm tra lỗi hoặc tiếp nhận một dự án xa lạ
**Khi nào nên sử dụng:** Bạn tiếp nhận một dự án mà mình chưa hiểu, hệ thống đang xuất hiện lỗi bất thường, muốn kiểm tra dữ liệu hoặc xác minh thông tin, hoặc muốn tránh việc AI tự suy diễn rồi đưa ra kết luận sai.
**Không nên sử dụng khi:** AI không có quyền truy cập vào mã nguồn, tệp dữ liệu hoặc nhật ký thực tế cần kiểm tra.

```
Trước tiên, chỉ kiểm tra và quan sát. Tuyệt đối không chỉnh sửa bất kỳ mã nguồn hay tệp nào.

Hãy hoàn toàn dựa trên bằng chứng thực tế (be empirical) để giúp tôi xác định:
- Hệ thống [tên hệ thống hoặc chức năng] hiện đang hoạt động như thế nào?
- Tại sao hiện tượng bất thường [mô tả lỗi] lại xảy ra?

Yêu cầu:
1. Kiểm tra các tệp, mã nguồn, dữ liệu và nhật ký liên quan.
2. Ghi rõ bạn đã kiểm tra những gì.
3. Xác định các nguyên nhân có khả năng xảy ra nhất.
4. Đưa ra bằng chứng thực tế cho từng nhận định.
5. Phân biệt rõ đâu là sự thật đã được xác minh và đâu mới chỉ là giả thuyết.
6. Nếu chưa đủ dữ liệu, hãy nói rõ cần thêm thông tin gì.

Không được đưa ra kết luận chỉ dựa trên suy đoán.
Tôi muốn biết hệ thống thực sự đang hoạt động như thế nào, không phải một lời giải thích nghe có vẻ hợp lý.
```

### PROMPT 4. Câu lệnh tiêu chuẩn để giao việc cho AI
**Khi nào nên sử dụng:** Viết chức năng mới, sửa lỗi, xử lý dữ liệu, xây dựng công cụ nhỏ, tự động hóa công việc (khoảng 80% công việc thông thường).
**Không nên sử dụng khi:** Đây là công việc thuần túy về cảm xúc hoặc thẩm mỹ, không có tiêu chí đúng sai khách quan.

```
Tôi muốn thực hiện công việc sau:

[Mô tả mục tiêu bằng một câu rõ ràng. Không cần hướng dẫn từng bước.]

**Tiêu chí hoàn thành:**
[Mô tả những điều kiện cụ thể để xác định công việc đã hoàn thành hay chưa.]

**Những điều cần lưu ý:**
[Ví dụ: Phải tái hiện được lỗi trước khi sửa. Không được thay đổi định dạng đầu ra hiện tại. Không được làm hỏng các chức năng khác.]

Hãy chủ động lựa chọn phương pháp thực hiện phù hợp nhất.
Sau khi hoàn thành, bắt buộc phải cung cấp bằng chứng từ kết quả chạy thực tế, chẳng hạn:
- Kết quả đầu ra.
- Ảnh chụp màn hình.
- Kết quả kiểm thử.
- So sánh trước và sau khi thay đổi.

Chỉ nói "đã biên dịch thành công" hoặc "đã sửa xong" là chưa đủ.
Tôi cần bằng chứng chứng minh rằng kết quả thực sự đáp ứng yêu cầu.
```

### PROMPT 5. Khi dự án quá tệ và muốn AI tái cấu trúc toàn diện
**Khi nào nên sử dụng:** Mã nguồn cũ có quá nhiều phần dư thừa, hệ thống chạy chậm, cấu trúc dự án ngày càng khó bảo trì, hoặc AI liên tục đưa ra những giải pháp vá víu, thiếu triệt để.
**Không nên sử dụng khi:** Không có hệ thống kiểm thử tự động, không có Git hoặc khả năng khôi phục phiên bản, đang thao tác với dữ liệu quan trọng mà không có bản sao lưu, hoặc có những thay đổi không thể hoàn tác.

```
Đừng chỉ đưa ra những bản vá nhỏ nhất hoặc những thay đổi mang tính đối phó.
Tôi muốn bạn kiểm tra và cải thiện toàn diện dự án theo những tiêu chuẩn cao dưới đây.
Tùy tình trạng thực tế, hãy ưu tiên thực hiện những mục tiêu phù hợp:

**1. Tinh giản mã nguồn**
Loại bỏ khoảng 50% phần mã nguồn dư thừa nếu có thể, nhưng không được làm mất bất kỳ chức năng hiện có nào.

**2. Tối ưu hiệu suất**
Mục tiêu là cải thiện tốc độ của các luồng xử lý cốt lõi lên tới 100 lần nếu điều kiện kỹ thuật cho phép.
Trước tiên phải đo đạc để xác định chính xác nguyên nhân gây chậm, không được tối ưu dựa trên suy đoán.

**3. Kiểm thử toàn diện**
Chuyển tất cả những lỗi từng được sửa trong lịch sử dự án thành các bài kiểm thử tự động phù hợp, bao gồm kiểm thử thuộc tính khi có thể.

**4. Tìm các giả định ngầm**
Tìm tất cả những giả định mà mã nguồn đang phụ thuộc nhưng chưa được thể hiện rõ ràng.
Hãy chứng minh chúng luôn đúng hoặc tìm ra những trường hợp phản ví dụ.

**5. So sánh các phương án**
Nếu có 2–3 cách triển khai khác nhau, hãy xây dựng các phiên bản có thể chạy và kiểm thử được để so sánh.
Sử dụng dữ liệu thực tế để đánh giá phương án tốt nhất.
Chỉ những vấn đề không thể xác định bằng thực nghiệm mới cần tôi quyết định.

**Nguyên tắc an toàn:**
- Kiểm tra trạng thái Git trước khi thay đổi.
- Bảo vệ các chức năng hiện có.
- Không thực hiện thao tác phá hủy dữ liệu khi chưa được xác nhận.
- Kiểm thử sau mỗi giai đoạn quan trọng.
- Có thể hoàn tác mọi thay đổi.

Tôi không muốn một bản vá tạm thời. Tôi muốn một hệ thống thực sự tốt hơn, sạch hơn và dễ bảo trì hơn.
```

### PROMPT 6. Khi có quá nhiều việc và muốn AI tự làm liên tục
**Khi nào nên sử dụng:** Chỉnh sửa hàng loạt tệp, chuyển đổi cấu trúc dữ liệu, tối ưu hệ thống trong thời gian dài, hoặc muốn giao một nhiệm vụ để AI tự thực hiện và quay lại kiểm tra sau.
**Không nên sử dụng khi:** AI không có khả năng tự kiểm tra kết quả. Nếu để nó tự động lặp lại mà không có cơ chế kiểm soát, sai lầm có thể tích lũy rất nhanh.

```
Tôi sẽ tạm thời rời khỏi đây. Hãy tiếp tục thực hiện công việc cho đến khi đạt được tiêu chí hoàn thành cuối cùng sau:

[Mô tả rõ kết quả cuối cùng cần đạt được]

Bạn được tự quyết định những vấn đề nhỏ có thể dễ dàng hoàn tác. Không cần dừng lại hỏi tôi về từng quyết định không quan trọng.

Hãy tuân thủ các nguyên tắc sau:
1. Mỗi lần chỉ thực hiện một thay đổi có thể kiểm soát.
2. Sau mỗi thay đổi, lập tức chạy kiểm tra.
3. Ghi lại một dòng nhật ký, bao gồm:
   - Đã thay đổi điều gì?
   - Tại sao cần thay đổi?
   - Kết quả kiểm tra thực tế ra sao?
4. Nếu thay đổi không mang lại hiệu quả, hãy hoàn tác.
5. Nếu gặp bế tắc, hãy thử một phương pháp khác.
6. Không được tiếp tục mở rộng thay đổi khi những lỗi quan trọng chưa được giải quyết.

Hãy chủ động làm việc trong phạm vi được cấp quyền.
Không thực hiện các thao tác phá hủy dữ liệu, triển khai lên môi trường thật hoặc thay đổi không thể hoàn tác khi chưa có sự xác nhận của tôi.

Sau khi hoàn thành, hãy viết một bản tổng kết ngắn gọn bằng ngôn ngữ dễ hiểu, bao gồm:
- Những việc đã thực hiện.
- Kết quả thực tế.
- Những vấn đề chưa giải quyết.
- Những việc cần tôi quyết định.
- Đề xuất của bạn.
- Các rủi ro còn tồn tại.
```

### PROMPT 7. Khi liên tục phải nhắc AI cùng một lỗi hoặc tài liệu quy tắc ngày càng dài
**Khi nào nên sử dụng:** Tài liệu hướng dẫn AI ngày càng dài, prompt có quá nhiều quy tắc, AI liên tục mắc lại cùng một lỗi, hoặc bạn đã phải sửa cùng một vấn đề từ hai lần trở lên.
**Không nên sử dụng khi:** Đây chỉ là công việc một lần và không cần duy trì quy trình lâu dài.

```
Hãy kiểm tra toàn bộ tài liệu hướng dẫn, quy tắc và prompt dài hiện có của dự án.
Đồng thời, xem lại những lỗi mà chúng ta đã phải sửa nhiều lần trong các cuộc trò chuyện gần đây.

Phân loại từng yêu cầu thành ba nhóm:

**Nhóm 1: Những điều mã nguồn đã thể hiện rõ ràng**
Nếu có thể nhận biết trực tiếp từ cấu trúc mã nguồn hoặc hệ thống hiện tại, hãy loại bỏ hướng dẫn văn bản dư thừa.

**Nhóm 2: Những điều có thể chuyển thành cơ chế kiểm tra tự động**
Nếu một yêu cầu có thể được thực hiện bằng:
- Script.
- Quy tắc Lint.
- Kiểm tra kiểu dữ liệu.
- Bài kiểm thử tự động.
Hãy chuyển nó thành cơ chế kiểm tra tương ứng, sau đó loại bỏ hướng dẫn văn bản không còn cần thiết.

**Nhóm 3: Những điều thực sự cần diễn đạt bằng văn bản**
Chỉ giữ lại những yêu cầu không thể biểu diễn hợp lý bằng mã nguồn hoặc công cụ kiểm tra.
Hãy rút gọn mỗi yêu cầu thành một câu ngắn gọn, rõ ràng.

**Cuối cùng, hãy kiểm chứng bằng thực nghiệm:**
Lấy một nhiệm vụ thực tế và so sánh hai trường hợp:
1. AI làm việc với bộ quy tắc đã tinh giản.
2. AI làm việc mà không có những quy tắc đó.

Nếu quy tắc không tạo ra sự cải thiện rõ ràng, hãy đề xuất loại bỏ.
Mục tiêu là giảm sự phức tạp, giảm token và nâng cao chất lượng thực tế của AI.
```

### PROMPT 8. Khi làm việc nhiều luồng và không nhớ AI đã thực hiện những gì
**Khi nào nên sử dụng:** Bạn mở nhiều cửa sổ AI cùng lúc, có nhiều Agent đang làm việc trên những phần khác nhau, AI trả lời quá dài và sử dụng nhiều thuật ngữ kỹ thuật, hoặc bạn không hiểu rõ nó đã thay đổi gì và tại sao lại chọn phương án đó.
**Không nên sử dụng khi:** Bạn vừa trực tiếp theo dõi toàn bộ một công việc đơn giản từ đầu đến cuối.

```
Trước tiên, đừng thay đổi bất kỳ mã nguồn nào.

Hãy sử dụng ngôn ngữ đời thường để giải thích cho tôi những việc đã xảy ra kể từ lần cuối tôi gửi tin nhắn.
Tôi muốn biết:
1. Bạn đã thay đổi những gì?
2. Tại sao bạn lại thực hiện những thay đổi đó?
3. Mục đích thực sự của từng thay đổi là gì?
4. Bạn đã cân nhắc những phương án nào khác?
5. Tại sao bạn không chọn những phương án còn lại?
6. Kết quả kiểm tra thực tế hiện tại ra sao?

Nếu có vấn đề cần tôi quyết định, chỉ trình bày những thông tin thực sự cần thiết để tôi có thể đưa ra quyết định.
Hãy cung cấp:
- Bối cảnh quan trọng.
- Bằng chứng thực tế.
- Các phương án.
- Ưu và nhược điểm.
- Đề xuất của bạn.

Không sử dụng quá nhiều thuật ngữ kỹ thuật nếu không cần thiết.
Tôi muốn hiểu rõ tình hình mà không phải đọc lại toàn bộ lịch sử làm việc.
```

### PROMPT 9. Khi quy trình nghiệp vụ phức tạp và lo ngại lỗi đồng thời
**Khi nào nên sử dụng:** Quy trình đặt hàng, thanh toán và hoàn tiền, phê duyệt quyền truy cập, hệ thống chuyển trạng thái, những chức năng có nhiều tác vụ chạy đồng thời, các quy trình có cơ chế thử lại khi gặp lỗi.
**Không nên sử dụng khi:** Chỉ làm trang giao diện tĩnh, viết một đoạn script đơn giản, hoặc không có nhiều trạng thái hoặc luồng xử lý phức tạp.

```
Trước tiên, tuyệt đối không chỉnh sửa mã nguồn.

Hãy phân tích toàn bộ chức năng sau:

[Tên chức năng hoặc mô tả quy trình]

**Bước 1. Vẽ sơ đồ quy trình**
Hãy mô tả toàn bộ quá trình hoạt động từ đầu đến cuối bằng một sơ đồ luồng.
Trong đó phải thể hiện:
- Tất cả trạng thái có thể xảy ra.
- Điều kiện chuyển đổi giữa các trạng thái.
- Các nhánh xử lý thành công và thất bại.
- Những tình huống ngoại lệ.
- Điểm bắt đầu và điểm kết thúc.

Hãy kiểm tra xem có trường hợp nào bị bỏ sót không.

**Bước 2. Tìm các tình huống có thể gây lỗi**
Đặc biệt kiểm tra:
- Hai tác vụ diễn ra đồng thời.
- Một yêu cầu được gửi lại nhiều lần.
- Quá trình xử lý bị gián đoạn.
- Máy chủ phản hồi chậm.
- Yêu cầu hết thời gian chờ.
- Một tác vụ thành công nhưng tác vụ tiếp theo thất bại.

Tìm các trường hợp có thể dẫn đến:
- Gửi thông báo trùng lặp.
- Ghi nhận giao dịch nhiều lần.
- Trạng thái bị mắc kẹt.
- Dữ liệu không đồng nhất.
- Quy trình không thể tiếp tục.

**Bước 3. Đưa ra các tình huống phản ví dụ**
Hãy mô tả những kịch bản cụ thể có thể khiến hệ thống hoạt động sai.
Chỉ ra nguyên nhân và hậu quả của từng trường hợp.

Sau khi tôi xác nhận sơ đồ và các vấn đề đã được phát hiện, chúng ta mới bắt đầu sửa mã nguồn.
Không tự ý thay đổi hệ thống trước khi hoàn thành bước phân tích.
```

### PROMPT 10. Khi đã dạy AI thực hiện một quy trình và muốn tái sử dụng lâu dài
**Khi nào nên sử dụng:** Bạn vừa hướng dẫn AI hoàn thành một quy trình phức tạp, muốn AI thực hiện lại công việc đó mỗi ngày, không muốn mỗi lần mở cuộc trò chuyện mới lại phải giải thích từ đầu, hoặc muốn chuẩn hóa quy trình thành một Skill.
**Không nên sử dụng khi:** Đây là công việc tạm thời và khả năng cao sẽ không cần thực hiện lại.

```
Bạn vừa thực hiện thành công công việc này theo đúng những yêu cầu mà chúng ta đã thống nhất.

Bây giờ, hãy chuyển toàn bộ quy trình vừa thực hiện thành một bộ hướng dẫn có thể tái sử dụng lâu dài (Skill).
Skill này cần ghi lại đầy đủ:
1. Mục tiêu của công việc.
2. Các bước thực hiện.
3. Những tiêu chí và nguyên tắc ra quyết định.
4. Các công cụ cần sử dụng.
5. Những điều kiện và giới hạn cần tuân thủ.
6. Cách xử lý các tình huống ngoại lệ.
7. Tiêu chuẩn đánh giá kết quả.
8. Quy trình kiểm tra và nghiệm thu cuối cùng.

Hãy tổ chức nội dung thành một tài liệu rõ ràng, có cấu trúc và dễ sử dụng.
Nếu có thể, hãy tạo các tệp cần thiết theo định dạng Skill mà nền tảng hiện tại hỗ trợ.
Từ những lần sau, khi tôi yêu cầu thực hiện công việc này, hãy sử dụng quy trình đã chuẩn hóa thay vì tự do thay đổi phương pháp mỗi lần.
Mục tiêu là tạo ra một quy trình ổn định, có thể lặp lại và cho kết quả nhất quán.
```

### PROMPT 11. Khi AI báo cáo đã tăng tốc 40% nhưng bạn nghi ngờ số liệu không chính xác
**Khi nào nên sử dụng:** AI vừa tối ưu hiệu suất, AI báo cáo tốc độ được cải thiện đáng kể, bạn nghi ngờ kết quả bị ảnh hưởng bởi bộ nhớ đệm, các bài kiểm thử có thể đã bỏ qua một số tình huống quan trọng, hoặc muốn xác minh kết quả trước và sau khi thay đổi.
**Không nên sử dụng khi:** Công việc không liên quan đến hiệu suất hoặc dữ liệu đo lường.

```
Trước tiên, đừng vội kết luận rằng hệ thống đã nhanh hơn hoặc được tối ưu thành công.
Tôi muốn bạn kiểm tra lại toàn bộ kết quả đo lường hiệu suất.

Hãy làm rõ những vấn đề sau:

**1. Điều kiện kiểm thử**
- Đã thực hiện tổng cộng bao nhiêu lần kiểm thử?
- Thời gian nhanh nhất là bao nhiêu?
- Thời gian chậm nhất là bao nhiêu?
- Thời gian trung bình là bao nhiêu?
- Dữ liệu kiểm thử có giống với dữ liệu thực tế trên môi trường sản phẩm không?

**2. Kiểm tra khả năng sai lệch số liệu**
Hãy xác minh xem kết quả có bị ảnh hưởng bởi:
- Bộ nhớ đệm đã được làm nóng trước.
- Một số nhánh xử lý quan trọng bị bỏ qua.
- Dữ liệu kiểm thử không đại diện cho thực tế.
- Đo nhầm chỉ số hiệu suất.
- Các điều kiện kiểm thử không đồng nhất.

**3. So sánh trước và sau**
Hãy thực hiện kiểm thử với cùng một điều kiện, cùng dữ liệu và cùng phương pháp đo.
Cung cấp:
- Kết quả đo trước khi thay đổi.
- Kết quả đo sau khi thay đổi.
- Số liệu thực tế.
- Chênh lệch phần trăm.
- Những khác biệt trong quá trình thực thi.

Tôi muốn nhìn thấy kết quả kiểm chứng được, không phải một báo cáo thành tích dựa trên những con số thiếu căn cứ.
Nếu chưa đủ bằng chứng, hãy nói rõ rằng chưa thể xác nhận hiệu suất đã được cải thiện.
```

### PROMPT 12. Khi dự án cũ ngày càng hỗn loạn và muốn dọn dẹp những sai lầm tích lũy
**Khi nào nên sử dụng:** Dự án đã tồn tại trong thời gian dài, có nhiều người hoặc nhiều AI Agent cùng chỉnh sửa, mã nguồn chứa nhiều đoạn xử lý tạm thời, các chú thích đã lỗi thời, hoặc AI mới thường xuyên sao chép những cách viết không tốt từ mã nguồn cũ.
**Không nên sử dụng khi:** Dự án mới bắt đầu xây dựng và cấu trúc vẫn đang thay đổi liên tục.

```
Trước tiên, đừng thêm bất kỳ chức năng mới nào.

Hãy kiểm tra lịch sử phát triển của dự án, bao gồm:
- Lịch sử commit trong Git (git log).
- Những lỗi đã từng được sửa.
- Các ý kiến trong quá trình đánh giá mã nguồn.
- Những thay đổi đã được thực hiện nhiều lần.
- Các đoạn mã tạm thời được thêm vào để xử lý vấn đề trước đây.

Mục tiêu là tìm ra những lỗi và cách xử lý kém hiệu quả mà chúng ta đã lặp đi lặp lại.

**1. Dọn dẹp chú thích và quy tắc**
- Xóa những chú thích chỉ đơn thuần diễn giải lại điều mà mã nguồn đã thể hiện rõ.
- Giữ lại những cảnh báo thực sự quan trọng.
- Chuyển những cảnh báo có thể kiểm tra được thành quy tắc Lint, kiểm tra kiểu dữ liệu hoặc bài kiểm thử tự động.

**2. Tìm những giải pháp tạm thời đã trở thành gánh nặng**
Hãy xác định:
- Những đoạn mã có thể xóa bỏ.
- Những cách xử lý tạm thời không còn cần thiết.
- Những cấu trúc cần được thiết kế lại.
- Những vấn đề đang khiến AI liên tục mắc lỗi.

Lập danh sách và giải thích lý do cho từng đề xuất.

**3. Tiến hành cải thiện có kiểm soát**
Sau khi tôi xác nhận, hãy thực hiện từng thay đổi nhỏ.
Mỗi thay đổi phải đi kèm:
- Lý do thực hiện.
- Mã nguồn trước và sau.
- Kết quả kiểm thử thực tế.
- Bằng chứng chứng minh không làm hỏng chức năng hiện có.

Không được chỉnh sửa hàng loạt mà không có kiểm soát.
Mục tiêu là làm cho dự án sạch hơn, dễ hiểu hơn và giúp những AI Agent trong tương lai không tiếp tục lặp lại các sai lầm cũ.
```

---

## Công thức làm việc với AI hàng ngày (4 bước)

1. **Nói rõ mục tiêu:** Tôi muốn đạt được điều gì? Vấn đề thực sự cần giải quyết là gì?
2. **Thống nhất cách hiểu:** Yêu cầu AI diễn đạt lại mục tiêu, phát hiện những thông tin còn thiếu và thống nhất tiêu chí hoàn thành.
3. **Thực hiện và kiểm chứng:** Cho AI chủ động lựa chọn phương pháp, nhưng phải kiểm tra bằng dữ liệu và kết quả chạy thực tế.
4. **Chuẩn hóa những gì đã học được:** Khi một vấn đề hoặc sai lầm lặp lại, chuyển nó thành Skill, quy tắc Lint hoặc bài kiểm thử tự động.

---

## Output Format

```
Prompt Craft (Lauren Poteto):
✅ 8 Nguyên tắc cốt lõi đã áp dụng
✅ Mục tiêu lớn, tham vọng đã được đặt
✅ AI đã diễn đạt lại mục tiêu bằng lời của nó
✅ Không chỉ sửa triệu chứng, đã xử lý nguyên nhân gốc rễ
✅ Kết quả được kiểm chứng bằng bằng chứng thực tế
✅ Thuật ngữ chuyên ngành đã được xác định và sử dụng
✅ Tài liệu hướng dẫn đã được tinh giản (văn bản → mã/Lint/test)
✅ Lỗi lặp lại đã được chuyển thành kiểm tra tự động
✅ 4 bước cộng tác hàng ngày đã tuân theo
⚠️  Chưa kiểm chứng bằng thực nghiệm (nếu chưa chạy thử)
📝 Khuyến nghị: [nếu có]
```

---

## Khi nào dùng skill này

- Giao tiếp với AI Agent cho việc viết mã, sửa lỗi, tái cấu trúc dự án.
- Cần viết prompt rõ ràng, dễ hiểu và có thể sao chép sử dụng ngay.
- Muốn đặt mục tiêu lớn, tham vọng thay vì chỉ cải thiện một chút.
- Muốn kiểm chứng kết quả AI bằng bằng chứng thực tế (dữ liệu, nhật ký, kiểm thử).
- Muốn chuyển những lỗi lặp lại thành Skill, quy tắc Lint hoặc kiểm tra tự động.
- Khi tài liệu hướng dẫn AI quá dài và cần tinh giản.
- Khi làm việc nhiều luồng, nhiều Agent và cần tóm tắt thay đổi thực tế.

---
**Lưu ý về nguồn gốc:** 12 bộ prompt trên là nội dung do tác giả 梭哈.AI (@SUOHA_AI) tổng hợp, diễn giải và thiết kế dựa trên những tư tưởng được chia sẻ bởi Lauren (@poteto). Đây không phải là 12 mẫu prompt nguyên bản do chính Lauren công bố, cũng không có nghĩa mọi nội dung đều phản ánh chính xác quan điểm của cô. Người đọc nên tham khảo thêm các bài đăng gốc, video diễn thuyết và tài liệu mã nguồn mở của Lauren, sau đó tự thử nghiệm với công việc thực tế để xây dựng phương pháp phù hợp.
